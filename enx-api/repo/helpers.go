package repo

// deref reads a nullable text column as "" when NULL.
func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
