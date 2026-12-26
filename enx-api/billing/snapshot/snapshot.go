// Package snapshot decides a durably received event that refreshes a
// subscription's snapshot: invoice.payment_failed, invoice.voided,
// customer.subscription.updated/deleted/pending_update_applied/
// pending_update_expired and subscription_schedule.* (ADR-067
// §积分随 Stripe 事件调整, amended by ADR-101). Such an event never grants
// credits, never classifies or accepts a subscription and never moves an
// owner's accepted pointer. The one credit exception is ADR-101: when
// customer.subscription.deleted or customer.subscription.updated observes
// the owner's current accepted subscription in an ended live status and the
// subscription pool's provenance matches it, Effects also expires that
// positive subscription pool in the same transaction.
//
// Stripe does not deliver events in order, so Handler records the
// subscription's live Stripe state rather than the payload's: a late event
// cannot regress the snapshot. It reads the store and Stripe outside any
// database transaction and writes nothing: the refresh (and any pool expiry)
// goes out as Effects, which the worker's task store commits with the task's
// next state under its claim, after revalidating the row version and any
// observed owner state Effects read.
package snapshot

import (
	"context"
	"errors"

	"enx-api/billing/acceptance"
	"enx-api/billing/creditperiod"
	"enx-api/billing/eligibility"
	"enx-api/billing/webhookevent"
)

// ErrStale: the subscription row changed, or was created, since Handle read
// it, so the refresh was not applied.
var ErrStale = errors.New("billing/snapshot: subscription changed since it was read")

// Reasons this package adds.
const (
	// ReasonNoSubscription: the event names no subscription, such as a
	// one-off invoice's failed payment; there is no snapshot to refresh.
	ReasonNoSubscription = "no_subscription"
	// ReasonUnknownPrice: the subscription's item is on a Price outside ENX's
	// configured tier Prices, such as a Dashboard mistake. Nothing changes
	// and ENX does not revert it in Stripe.
	ReasonUnknownPrice = "unknown_subscription_price"
	// ReasonAmbiguousItems: the subscription has no item, several items, or
	// more items than Stripe returned; ENX subscriptions have exactly one.
	ReasonAmbiguousItems = "ambiguous_subscription_items"
)

// Live is a subscription's live Stripe state.
type Live struct {
	eligibility.Live
	// CustomerID is the subscription's Stripe Customer.
	CustomerID string
	// PriceIDs are the Prices of the subscription's items, in Stripe's order.
	PriceIDs []string
	// ItemsComplete is false when Stripe has more items than it returned.
	ItemsComplete bool
}

// Subscription is ENX's record of a Stripe subscription. Known is false when
// ENX has no row for it yet.
type Subscription struct {
	Known bool
	// OwnerUserID is the subscription's attributed owner, "" when unowned.
	OwnerUserID string
	// Version changes on every write to the row.
	Version int64
}

// Owner is the subscription owner's billing state observed before the commit
// transaction, used to decide whether an ended subscription's pool expires
// (ADR-101).
type Owner struct {
	AcceptedID          string
	Revision            int64
	Deletion            acceptance.Deletion
	Pool                creditperiod.Pool
	SubscriptionBalance int64
}

// Store reads ENX's subscription and owner records.
type Store interface {
	Subscription(ctx context.Context, subscriptionID string) (Subscription, error)
	Owner(ctx context.Context, userID string) (Owner, error)
}

// Stripe reads live Stripe state.
type Stripe interface {
	Subscription(ctx context.Context, subscriptionID string) (Live, error)
}

// PoolExpiry zeroes the owner's positive subscription pool when their
// accepted subscription ends (ADR-101). ApplySnapshot revalidates UserID,
// AcceptedID, Revision and NoDeletion before writing; any mismatch is
// ErrStale.
type PoolExpiry struct {
	UserID     string
	AcceptedID string
	Revision   int64
}

// Effects refresh one subscription's snapshot and optionally expire its
// subscription pool. Save applies them only while the row is still at
// Version, or still absent when Known is false; a row ENX had none of is
// created with no owner and no classification. When Expire is non-nil, Save
// also revalidates the owner's accepted pointer, billing revision and
// deletion state. Otherwise it changes nothing, returns ErrStale and the
// worker retries.
type Effects struct {
	SubscriptionID string
	Known          bool
	Version        int64
	// CustomerID is the subscription's Stripe Customer, recorded on a row
	// ENX creates. A Stripe subscription never changes Customer, so an
	// existing row keeps its own.
	CustomerID string
	// State is the live Stripe state: status, scheduled cancellation, current
	// period end, pending update and attached schedule.
	State eligibility.Live
	// PriceID is the item's current Price and Tier its configured tier: the
	// subscription's effective tier.
	PriceID string
	Tier    string
	// Expire, when non-nil, zeroes the owner's positive subscription pool
	// and records one EXPIRE ledger row for SubscriptionID (ADR-101).
	Expire *PoolExpiry
}

// Handler decides snapshot events.
type Handler struct {
	store        Store
	stripe       Stripe
	tierForPrice map[string]string
}

// NewHandler returns a handler. tierForPrice maps each configured tier Price
// ID to its tier.
func NewHandler(store Store, stripe Stripe, tierForPrice map[string]string) *Handler {
	return &Handler{store: store, stripe: stripe, tierForPrice: tierForPrice}
}

// Handle decides one snapshot event from the Subscription ID receipt parsed.
// An event naming no subscription has no effect. A subscription whose one
// item ENX cannot map to a configured tier needs attention with nothing
// changed. Otherwise the snapshot takes the live Stripe state, whatever the
// subscription's owner, classification or the owner's deletion gate: it is
// financial context, and no entitlement is granted here. For
// customer.subscription.deleted or customer.subscription.updated on an ended
// accepted subscription whose owner has no deletion gate and whose pool
// provenance matches this subscription with a positive balance, Effects also
// expires the subscription pool (ADR-101).
func (h *Handler) Handle(ctx context.Context, s webhookevent.StoredTask) webhookevent.Result {
	id := s.Task.SubscriptionID
	if id == "" {
		return webhookevent.Result{Step: webhookevent.NoEffect, Reason: ReasonNoSubscription}
	}
	sub, err := h.store.Subscription(ctx, id)
	if err != nil {
		return transient(err)
	}
	var owner Owner
	checkExpiry := isExpiryEvent(s.Task.Type) && sub.Known && sub.OwnerUserID != ""
	if checkExpiry {
		owner, err = h.store.Owner(ctx, sub.OwnerUserID)
		if err != nil {
			return transient(err)
		}
	}
	live, err := h.stripe.Subscription(ctx, id)
	if err != nil {
		return transient(err)
	}
	if !live.ItemsComplete || len(live.PriceIDs) != 1 {
		return webhookevent.Result{Step: webhookevent.Unrecoverable, Reason: ReasonAmbiguousItems}
	}
	priceID := live.PriceIDs[0]
	tier, ok := h.tierForPrice[priceID]
	if !ok {
		return webhookevent.Result{Step: webhookevent.Unrecoverable, Reason: ReasonUnknownPrice}
	}
	effects := Effects{
		SubscriptionID: id, Known: sub.Known, Version: sub.Version, CustomerID: live.CustomerID,
		State: live.Live, PriceID: priceID, Tier: tier,
	}
	if checkExpiry && acceptance.Ended(live.Status) &&
		owner.Deletion == acceptance.NoDeletion &&
		owner.AcceptedID == id &&
		owner.Pool.Source.SubscriptionID == id &&
		owner.SubscriptionBalance > 0 {
		effects.Expire = &PoolExpiry{
			UserID:     sub.OwnerUserID,
			AcceptedID: owner.AcceptedID,
			Revision:   owner.Revision,
		}
	}
	return webhookevent.Result{Step: webhookevent.Handled, Effects: effects}
}

func isExpiryEvent(eventType string) bool {
	return eventType == "customer.subscription.deleted" || eventType == "customer.subscription.updated"
}

func transient(err error) webhookevent.Result {
	return webhookevent.Result{Step: webhookevent.Transient, Reason: err.Error()}
}
