package business

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"golang.org/x/text/unicode/norm"
)

// A slug is how the web app names a business in its addresses (/b/harbour-and-vine). It is
// unique across businesses without regard to case. The id stays the business's identity: the
// API resolves a slug only among the caller's own memberships.

var (
	slugFormat   = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{1,48}[a-z0-9])$`)
	companyTail  = regexp.MustCompile(`([^a-z0-9]+(pty|proprietary|ltd|limited|inc|cc|npc|rf))+[^a-z0-9]*$`)
	nonSlugChars = regexp.MustCompile(`[^a-z0-9]+`)
)

// Slugify turns a business name into a slug: lower case, accents dropped, "&" read as "and",
// company suffixes such as "(Pty) Ltd" removed, other characters collapsed to hyphens. A name
// too short for a slug gets "-business" added.
// Migration 00006 applies the same rules to businesses that existed before slugs.
func Slugify(name string) string {
	var b strings.Builder
	for _, r := range norm.NFD.String(strings.ToLower(strings.TrimSpace(name))) {
		if !unicode.Is(unicode.Mn, r) {
			b.WriteRune(r)
		}
	}
	s := strings.ReplaceAll(b.String(), "&", " and ")
	s = companyTail.ReplaceAllString(s, "")
	s = strings.Trim(nonSlugChars.ReplaceAllString(s, "-"), "-")
	if len(s) > 44 {
		s = strings.TrimRight(s[:44], "-")
	}
	switch {
	case s == "":
		return "business"
	case len(s) < 3:
		return s + "-business"
	}
	return s
}

// ValidSlug reports whether s can be stored as a slug. Slugs shaped like an id are refused so
// an address can never mean both.
func ValidSlug(s string) bool {
	if _, err := uuid.Parse(s); err == nil {
		return false
	}
	return slugFormat.MatchString(s)
}

// claimSlug gives the business the first free slug among base, base-2, base-3 and so on. Other
// businesses are invisible under row-level security, so a taken slug is found by the unique index:
// each attempt runs in a savepoint that is rolled back when the slug is in use.
func claimSlug(ctx context.Context, tx pgx.Tx, id uuid.UUID, base string) (string, error) {
	for n := 1; n <= 200; n++ {
		candidate := base
		if n > 1 {
			candidate = fmt.Sprintf("%s-%d", base, n)
		}
		sp, err := tx.Begin(ctx)
		if err != nil {
			return "", err
		}
		_, err = sp.Exec(ctx, `UPDATE businesses SET slug = $2 WHERE id = $1`, id, candidate)
		if err == nil {
			return candidate, sp.Commit(ctx)
		}
		if rerr := sp.Rollback(ctx); rerr != nil {
			return "", rerr
		}
		if !database.IsUnique(err, "businesses_slug") {
			return "", err
		}
	}
	return "", fmt.Errorf("no free slug for %q", base)
}

// placeholderSlug is unique and valid, held only until claimSlug sets the real one in the same
// transaction.
func placeholderSlug(id uuid.UUID) string {
	return "b-" + strings.ReplaceAll(id.String(), "-", "")[:30]
}
