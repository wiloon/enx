package adapters

import (
	"context"
	"errors"
	"fmt"
	"time"

	"enx-api/account"
	"enx-api/platform/logger"
	"enx-api/platform/sqlitex"
	"enx-api/schema"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// NewUserHook runs once per provisioned user, inside the transaction that
// creates the users row. The server wires the trial grant and welcome email.
//
// NewUser writes through tx only: a second connection would wait on the
// outer transaction's write lock until busy_timeout. Users runs it in a
// savepoint, so a returned error leaves none of its writes behind; the error
// is logged and the user is still committed. afterCommit, when non-nil, is
// called only if NewUser returned no error and the outer transaction
// committed (ADR-078 Decision 9).
type NewUserHook interface {
	NewUser(ctx context.Context, tx *gorm.DB, userID, email string) (afterCommit func(), err error)
}

// Users is the users table as account.UserByID, account.UsersByEmail and
// account.SignInStore. It reads the injected handle only, never sqlitex.DB.
type Users struct {
	db        *gorm.DB
	hooks     []NewUserHook
	openGuard func(*gorm.DB) account.GuardReader
}

var (
	_ account.UserByID             = (*Users)(nil)
	_ account.UsersByEmail         = (*Users)(nil)
	_ account.SignInStore          = (*Users)(nil)
	_ account.TokenRevocationStore = (*Users)(nil)
)

// NewUsers returns Users over db. Each non-nil hook runs for every user the
// sign-in creates, with its own savepoint.
func NewUsers(db *gorm.DB, hooks ...NewUserHook) *Users {
	return &Users{db: db, hooks: hooks}
}

// UseGuard installs the reader opened for the pool or for a writer transaction.
func (u *Users) UseGuard(open func(*gorm.DB) account.GuardReader) {
	u.openGuard = open
}

// GuardReader returns the guard bound to this handle, or nil when none is installed.
func (u *Users) GuardReader() account.GuardReader {
	if u.openGuard == nil {
		return nil
	}
	return u.openGuard(u.db)
}

func (u *Users) bound(db *gorm.DB) *Users {
	next := *u
	next.db = db
	return &next
}

// toUser is the one mapping from a users row to an account.User.
func toUser(r schema.User) account.User {
	var tokensRevokedAt *int64
	if r.TokensRevokedAt != nil {
		v := *r.TokensRevokedAt
		tokensRevokedAt = &v
	}
	method := ""
	if r.RegistrationMethod != nil {
		method = *r.RegistrationMethod
	}
	return account.User{
		ID:                 r.Id,
		AuthSubject:        r.AuthSubject,
		Email:              r.Email,
		Status:             account.Status(r.Status),
		Name:               r.Name,
		AvatarURL:          r.AvatarUrl,
		CreatedAt:          r.CreatedAt,
		LastLoginTime:      r.LastLoginTime,
		TokensRevokedAt:    tokensRevokedAt,
		RegistrationMethod: method,
	}
}

func (u *Users) first(ctx context.Context, column, value string) (account.User, bool, error) {
	var row schema.User
	err := u.db.WithContext(ctx).Where(column+" = ?", value).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return account.User{}, false, nil
	}
	if err != nil {
		return account.User{}, false, err
	}
	return toUser(row), true, nil
}

// Get finds a user by local ID.
func (u *Users) Get(ctx context.Context, id string) (account.User, bool, error) {
	return u.first(ctx, "id", id)
}

// GetBySubject finds a user by external auth subject.
func (u *Users) GetBySubject(ctx context.Context, authSubject string) (account.User, bool, error) {
	return u.first(ctx, "auth_subject", authSubject)
}

// GetByEmail returns every user with exactly this email, oldest first.
func (u *Users) GetByEmail(ctx context.Context, email string) ([]account.User, error) {
	var rows []schema.User
	if err := u.db.WithContext(ctx).Where("email = ?", email).Order("created_at, id").Find(&rows).Error; err != nil {
		return nil, err
	}
	users := make([]account.User, len(rows))
	for i, r := range rows {
		users[i] = toUser(r)
	}
	return users, nil
}

// Create stores a new user together with the successful hooks' writes.
// A request that lost the race for the same auth subject gets the winner back
// with created false.
func (u *Users) Create(ctx context.Context, user account.User) (account.User, bool, error) {
	var row schema.User
	var created bool
	var afterCommit []func()
	err := u.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		row, created, afterCommit, err = u.insert(ctx, tx, user)
		return err
	})
	if err != nil {
		return account.User{}, false, err
	}
	if !created {
		winner, err := u.insertWinner(ctx, user.AuthSubject)
		return winner, false, err
	}
	logger.Infof("provisioned user auth_subject=%s id=%s name=%s", user.AuthSubject, user.ID, user.Name)
	for _, callback := range afterCommit {
		callback()
	}
	return toUser(row), true, nil
}

func (u *Users) insertWinner(ctx context.Context, subject string) (account.User, error) {
	var winner schema.User
	if err := u.db.WithContext(ctx).Where("auth_subject = ?", subject).First(&winner).Error; err != nil {
		return account.User{}, fmt.Errorf("re-read winner after a lost insert: %w", err)
	}
	return toUser(winner), nil
}

// insert leaves commit and callback delivery to the transaction owner.
func (u *Users) insert(ctx context.Context, tx *gorm.DB, user account.User) (schema.User, bool, []func(), error) {
	if u.openGuard != nil {
		if err := account.RecheckGuard(ctx, u.openGuard(tx)); err != nil {
			return schema.User{}, false, nil, err
		}
	}
	row := schema.User{
		Id:            user.ID,
		AuthSubject:   user.AuthSubject,
		Name:          user.Name,
		Email:         user.Email,
		Status:        string(user.Status),
		AvatarUrl:     user.AvatarURL,
		CreatedAt:     user.CreatedAt,
		UpdatedAt:     user.CreatedAt,
		LastLoginTime: user.LastLoginTime,
	}
	// An empty method stays NULL. OnConflict DoNothing leaves the winner's value.
	if user.RegistrationMethod != "" {
		row.RegistrationMethod = &user.RegistrationMethod
	}
	// A concurrent first request may have provisioned the same subject
	// since the caller's read. Only a clash on auth_subject is skipped;
	// any other constraint failure still surfaces.
	created := tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "auth_subject"}},
		DoNothing: true,
	}).Create(&row)
	if created.Error != nil {
		return schema.User{}, false, nil, created.Error
	}
	if created.RowsAffected == 0 {
		return schema.User{}, false, nil, nil
	}
	if hmac := user.WeChatTrialIdentityHMAC; hmac != "" {
		if err := tx.Transaction(func(sp *gorm.DB) error {
			return NewUsers(sp).SetWeChatTrialIdentityHMAC(ctx, user.ID, &hmac)
		}); err != nil {
			logger.Errorf("trial identity association failed for user %s: %v", user.ID, err)
		}
	}
	var afterCommit []func()
	for _, hook := range u.hooks {
		if hook == nil {
			continue
		}
		var callback func()
		if err := tx.Transaction(func(sp *gorm.DB) error {
			var err error
			callback, err = hook.NewUser(ctx, sp, user.ID, user.Email)
			return err
		}); err != nil {
			logger.Errorf("new-user hook %T failed for user %s: %v", hook, user.ID, err)
		} else if callback != nil {
			afterCommit = append(afterCommit, callback)
		}
	}
	return row, true, afterCommit, nil
}

// UpdateProfile writes the profile fields. The statement's values stay out of
// the SQL log: they are personal data.
func (u *Users) UpdateProfile(ctx context.Context, userID, email, name, avatarURL string, at time.Time) error {
	return sqlitex.WithoutLoggedValues(u.db).WithContext(ctx).Model(&schema.User{}).Where("id = ?", userID).Updates(map[string]interface{}{
		"email":      email,
		"name":       name,
		"avatar_url": avatarURL,
		"updated_at": at,
	}).Error
}

// UpdateLastLogin writes the last login time.
func (u *Users) UpdateLastLogin(ctx context.Context, userID string, at time.Time) error {
	return u.db.WithContext(ctx).Model(&schema.User{}).Where("id = ?", userID).Updates(map[string]interface{}{
		"last_login_time": at,
		"updated_at":      at,
	}).Error
}

// AdvanceTokensRevokedAt atomically raises the account's ADR-172 access-token
// cutoff to at least cutoffUnix (an issuer-aligned Unix-second timestamp).
// Equal or lower values leave the stored cutoff unchanged.
func (u *Users) AdvanceTokensRevokedAt(ctx context.Context, userID string, cutoffUnix int64) error {
	if cutoffUnix <= 0 {
		return fmt.Errorf("account: invalid token revocation cutoff %d", cutoffUnix)
	}
	res := u.db.WithContext(ctx).Exec(
		`UPDATE users
		 SET tokens_revoked_at = CASE
		     WHEN tokens_revoked_at IS NULL OR tokens_revoked_at < ? THEN ?
		     ELSE tokens_revoked_at
		 END
		 WHERE id = ?`,
		cutoffUnix, cutoffUnix, userID,
	)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return account.ErrUserNotFound
	}
	return nil
}
