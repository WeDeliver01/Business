package tests

import (
	"strings"
	"testing"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type bizOut struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
}

// A business is addressed by its slug as well as its id. A slug resolves only among the caller's
// own businesses, two businesses with the same name get different slugs, and the owner can change
// it to any free, well-formed value.
func TestBusinessSlugs(t *testing.T) {
	env := testkit.New(t)
	a := env.Signup("Karoo Leather", true)
	var biz bizOut
	a.Must(200, "GET", a.B(""), nil, &biz)
	if !strings.HasPrefix(biz.Slug, "karoo-leather") {
		t.Fatalf("slug %q should come from the name without (Pty) Ltd", biz.Slug)
	}

	// The same name again, by another owner, gets its own slug.
	b := env.Client()
	b.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": "second.karoo@example.co.za", "password": "correct horse battery staple", "full_name": "Second Karoo", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	var other bizOut
	b.Must(201, "POST", "/api/v1/businesses", map[string]any{"legal_name": "Karoo Leather (Pty) Ltd"}, &other)
	if other.Slug == biz.Slug || !strings.HasPrefix(other.Slug, "karoo-leather-") {
		t.Fatalf("second slug %q should differ from %q", other.Slug, biz.Slug)
	}

	// Every business route answers by slug, and by id as before.
	var bySlug bizOut
	a.Must(200, "GET", "/api/v1/businesses/"+biz.Slug, nil, &bySlug)
	if bySlug.ID != biz.ID {
		t.Fatalf("slug resolved to %s, want %s", bySlug.ID, biz.ID)
	}
	a.Must(200, "GET", "/api/v1/businesses/"+strings.ToUpper(biz.Slug)+"/accounts", nil, nil)
	a.Must(200, "GET", "/api/v1/businesses/"+biz.ID+"/accounts", nil, nil)

	// Another user's slug looks exactly like one that does not exist.
	if got := a.Do("GET", "/api/v1/businesses/"+other.Slug, nil, nil); got != 404 {
		t.Fatalf("someone else's slug: status %d, want 404", got)
	}
	if got := a.Do("GET", "/api/v1/businesses/no-such-business", nil, nil); got != 404 {
		t.Fatalf("unknown slug: status %d, want 404", got)
	}

	// Changing it: taken, malformed and id-shaped slugs are refused with the field named.
	for _, bad := range []string{other.Slug, "No Spaces", "ab", biz.ID} {
		var e struct {
			Error struct {
				Fields map[string]string `json:"fields"`
			} `json:"error"`
		}
		if got := a.Do("PATCH", a.B(""), map[string]any{"slug": bad}, &e); got != 422 || e.Error.Fields["slug"] == "" {
			t.Fatalf("slug %q: status %d, fields %v; want 422 on slug", bad, got, e.Error.Fields)
		}
	}
	var changed bizOut
	a.Must(200, "PATCH", a.B(""), map[string]any{"slug": "Karoo-Hides"}, &changed)
	if changed.Slug != "karoo-hides" {
		t.Fatalf("slug %q, want karoo-hides", changed.Slug)
	}
	a.Must(200, "GET", "/api/v1/businesses/karoo-hides", nil, nil)
	if got := a.Do("GET", "/api/v1/businesses/"+biz.Slug, nil, nil); got != 404 {
		t.Fatalf("the old slug should no longer resolve: %d", got)
	}

	// A member who is not the owner reaches the business by slug too.
	m := env.Invite(a, "Lindiwe Member", "viewer")
	m.Must(200, "GET", "/api/v1/businesses/karoo-hides", nil, nil)
}
