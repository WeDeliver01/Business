package tests

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

func newReq(method, url, body string) (*http.Request, error) {
	r, err := http.NewRequest(method, url, strings.NewReader(body))
	if err == nil {
		r.Header.Set("Content-Type", "application/json")
	}
	return r, err
}

func scopeOf(t *testing.T, env *testkit.Env, c *testkit.Client) database.Scope {
	t.Helper()
	var me struct{ ID string }
	c.Must(200, "GET", "/api/v1/me", nil, &me)
	return database.Scope{BusinessID: uuid.MustParse(c.Biz), UserID: uuid.MustParse(me.ID)}
}

var _ = context.Background
