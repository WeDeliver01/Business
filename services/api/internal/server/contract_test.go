package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/wedeliver01/business-os/services/api/internal/apidoc"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/openapi"
)

const regenerate = "run: python3 tools/gen_routes.py && go run ./cmd/openapi"

// TestOpenAPIContract keeps the published contract and the mounted router identical: every
// route is documented, every documented operation exists, and the committed document is current.
func TestOpenAPIContract(t *testing.T) {
	h, err := New(Deps{Config: config.Config{
		AppSecret: []byte("0123456789abcdef0123456789abcdef"), EncryptionKey: []byte("development-only-encryption-key!"),
		StorageDriver: "local", StorageDir: t.TempDir(),
	}, Mailer: &mailer.Log{}})
	if err != nil {
		t.Fatal(err)
	}
	var mounted []string
	err = chi.Walk(h.(chi.Routes), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if route != "/" {
			route = strings.TrimSuffix(route, "/")
		}
		mounted = append(mounted, method+" "+route)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var documented []string
	for _, o := range apidoc.Ops() {
		documented = append(documented, o.Method+" "+o.Path)
	}
	for _, m := range mounted {
		if !slices.Contains(documented, m) {
			t.Errorf("mounted but undocumented: %s (%s)", m, regenerate)
		}
	}
	for _, d := range documented {
		if !slices.Contains(mounted, d) {
			t.Errorf("documented but not mounted: %s (%s)", d, regenerate)
		}
	}

	spec, err := apidoc.JSON()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(spec, openapi.JSON) {
		_ = os.WriteFile(t.TempDir()+"/openapi.json", spec, 0o644)
		t.Errorf("openapi/openapi.json is stale (%s)", regenerate)
	}

	// Every reference resolves and every operation id is unique.
	var doc struct {
		Paths map[string]map[string]struct {
			OperationID string `json:"operationId"`
		} `json:"paths"`
		Components struct {
			Schemas   map[string]json.RawMessage `json:"schemas"`
			Responses map[string]json.RawMessage `json:"responses"`
		} `json:"components"`
	}
	if err := json.Unmarshal(spec, &doc); err != nil {
		t.Fatal(err)
	}
	for _, m := range regexp.MustCompile(`"\$ref": "#/components/(schemas|responses)/(\w+)"`).FindAllSubmatch(spec, -1) {
		var ok bool
		if string(m[1]) == "schemas" {
			_, ok = doc.Components.Schemas[string(m[2])]
		} else {
			_, ok = doc.Components.Responses[string(m[2])]
		}
		if !ok {
			t.Errorf("unresolved reference %s", m[0])
		}
	}
	ids := map[string]string{}
	for path, item := range doc.Paths {
		for method, op := range item {
			if prev, dup := ids[op.OperationID]; dup || op.OperationID == "" {
				t.Errorf("operationId %q on %s %s also on %s", op.OperationID, method, path, prev)
			}
			ids[op.OperationID] = method + " " + path
		}
	}

	// The served document is the committed one.
	rec := httptestRecorder()
	h.ServeHTTP(rec, mustRequest(t, "GET", "/api/v1/openapi.json"))
	if rec.Code != 200 || !bytes.Equal(rec.Body.Bytes(), openapi.JSON) {
		t.Errorf("GET /api/v1/openapi.json: %d", rec.Code)
	}
}

func httptestRecorder() *httptest.ResponseRecorder { return httptest.NewRecorder() }

func mustRequest(t *testing.T, method, target string) *http.Request {
	t.Helper()
	return httptest.NewRequest(method, target, nil)
}
