// Command openapi writes openapi/openapi.json from the route table and the handlers' Go types.
//
//	python3 tools/gen_routes.py && go run ./cmd/openapi
package main

import (
	"log"
	"os"
	"path/filepath"

	"github.com/wedeliver01/business-os/services/api/internal/apidoc"
)

func main() {
	out := "openapi/openapi.json"
	if len(os.Args) > 1 {
		out = os.Args[1]
	}
	b, err := apidoc.JSON()
	if err != nil {
		log.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
		log.Fatal(err)
	}
	if err := os.WriteFile(out, b, 0o644); err != nil {
		log.Fatal(err)
	}
	log.Printf("wrote %s (%d bytes)", out, len(b))
}
