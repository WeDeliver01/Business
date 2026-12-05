# 0006. OpenAPI generated from Go types; typed client generated from OpenAPI

Status: accepted

## Context

A hand-written API description drifts from the code within weeks, and a hand-written client drifts from both.

## Decision

- `tools/gen_routes.py` reads each package's route registrations and handler signatures and writes `internal/apidoc/routes_gen.go`: method, path, required permissions, query parameters, and the request and response Go types.
- `cmd/openapi` reflects those types into an OpenAPI 3.1 document (`openapi/openapi.json`), embedded in the binary and served at `/api/v1/openapi.json`.
- The web app generates `src/lib/api/schema.d.ts` from it with openapi-typescript and calls the API through openapi-fetch and openapi-react-query, so paths, parameters and payloads are type-checked.
- A contract test keeps the router and the document identical: every mounted route is documented, every documented operation exists, and the committed document is current. CI also regenerates the TypeScript types and fails on any difference.

## Consequences

- The client cannot call an endpoint that does not exist or send a field the server does not accept without a type error.
- Request schemas are generated without `required` lists, so in TypeScript every request field is optional; the server's validation is the authority and its errors map onto form fields.
