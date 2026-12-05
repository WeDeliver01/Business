// Package openapi holds the generated OpenAPI 3.1 document, served at /api/v1/openapi.json.
// Regenerate it with: python3 tools/gen_routes.py && go run ./cmd/openapi
package openapi

import _ "embed"

//go:embed openapi.json
var JSON []byte
