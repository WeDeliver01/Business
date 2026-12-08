// Package apidoc builds the OpenAPI 3.1 description of the API from the Go types the handlers
// actually decode and encode. routes_gen.go is generated from the handlers' Routes functions by
// tools/gen_routes.py; the contract test in this package fails when a mounted route is missing
// from it, when it lists a route that is not mounted, or when openapi/openapi.json is stale.
package apidoc

import (
	"encoding"
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"

	"github.com/wedeliver01/business-os/services/api/internal/identity"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// Op is one documented operation.
type Op struct {
	Method, Path, Tag, Handler string
	Status                     int
	Public                     bool
	Permissions                []authz.Permission
	Query                      []Param
	In, Out                    reflect.Type
	AnyIn                      bool     // a JSON body the generator could not type
	Multipart                  []string // form fields, the first being the file
	Binary                     bool     // the response is the stored file itself
	Summary                    string
}

// Param is a query parameter: name and kind (date, uuid, int or string).
type Param struct{ Name, Kind string }

func typeOf[T any]() reflect.Type { return reflect.TypeFor[T]() }

// overrides fill in what the generator cannot see in the handler source.
var overrides = map[string]func(*Op){
	"POST /api/v1/auth/forgot-password": func(o *Op) {
		o.Out = typeOf[struct {
			Status string `json:"status"`
		}]()
	},
	"GET /api/v1/businesses/{businessID}/documents/{id}/download": func(o *Op) { o.Binary = true },
	"GET /api/v1/permissions": func(o *Op) {
		o.Out = typeOf[struct {
			Permissions []struct {
				Permission  authz.Permission `json:"permission"`
				Group       string           `json:"group"`
				Description string           `json:"description"`
			} `json:"permissions"`
			Roles []string `json:"roles"`
		}]()
	},
}

// infra routes are mounted outside /api/v1 by the server itself.
var infra = []Op{
	{Method: "GET", Path: "/healthz", Tag: "system", Handler: "healthz", Status: 200, Public: true, Summary: "Liveness probe",
		Out: typeOf[struct {
			Status string `json:"status"`
		}]()},
	{Method: "GET", Path: "/readyz", Tag: "system", Handler: "readyz", Status: 200, Public: true, Summary: "Readiness probe: the database answers",
		Out: typeOf[struct {
			Status string `json:"status"`
		}]()},
	{Method: "GET", Path: "/api/v1/openapi.json", Tag: "system", Handler: "openapi", Status: 200, Public: true, Summary: "This document",
		Out: typeOf[map[string]any]()},
}

// Ops returns every documented operation, sorted by path then method.
func Ops() []Op {
	out := append([]Op{}, infra...)
	for _, o := range generated {
		if f := overrides[o.Method+" "+o.Path]; f != nil {
			f(&o)
		}
		out = append(out, o)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Path != out[j].Path {
			return out[i].Path < out[j].Path
		}
		return out[i].Method < out[j].Method
	})
	return out
}

// ---- spec ---------------------------------------------------------------------------------------

type obj = map[string]any

var tagInfo = []struct{ name, description string }{
	{"identity", "Accounts, sessions, MFA and password recovery"},
	{"business", "Businesses (tenants), members, roles, invitations, settings, audit and notifications"},
	{"ledger", "Chart of accounts, double-entry journals, periods and the general ledger"},
	{"contacts", "Customers, suppliers and products"},
	{"costing", "Projects, jobs, cost centres, recurring commitments and fixed assets"},
	{"invoicing", "Quotes, sales invoices and credit notes"},
	{"expenses", "Supplier bills and expense claims"},
	{"payments", "Customer receipts and supplier payments"},
	{"documents", "Stored source documents"},
	{"banking", "Bank accounts, statement imports and bank transactions"},
	{"reconciliation", "Matching bank lines to the ledger"},
	{"reports", "Financial statements, VAT, ageing, profitability, break-even and the dashboard"},
	{"forecasting", "Cash flow forecast, scenarios, snapshots and accuracy"},
	{"procurement", "Supplier catalogue, landed-cost comparison, requests, quotes, orders, receipts and 3-way match"},
	{"readiness", "Funding readiness score, assessments and the lender pack"},
	{"privacy", "Legal documents, permission records, privacy requests and the Information Officer's governance tools"},
	{"intelligence", "Financial intelligence: metrics with their data quality, the financial health assessment and funding readiness"},
	{"funding", "Funding interest, opportunities, sharing authorisations, the disclosure gate and the funding desk"},
	{"system", "Health probes and this document"},
}

// Spec returns the OpenAPI document.
func Spec() obj {
	g := &gen{schemas: obj{}, inName: map[reflect.Type]string{}, outName: map[reflect.Type]string{}}
	ops := Ops()
	g.plan(ops)
	paths := obj{}
	ids := map[string]int{}
	for _, o := range ops {
		item, _ := paths[o.Path].(obj)
		if item == nil {
			item = obj{}
			paths[o.Path] = item
		}
		id := lowerFirst(o.Tag) + upperFirst(o.Handler)
		if ids[id]++; ids[id] > 1 {
			id += upperFirst(strings.ToLower(o.Method))
		}
		item[strings.ToLower(o.Method)] = g.operation(o, id)
	}
	tags := []obj{}
	for _, t := range tagInfo {
		tags = append(tags, obj{"name": t.name, "description": t.description})
	}
	g.schemas["Error"] = obj{
		"type": "object", "required": []string{"error"},
		"properties": obj{"error": obj{
			"type": "object", "required": []string{"code", "message", "request_id"},
			"properties": obj{
				"code":       obj{"type": "string", "description": "Stable machine-readable code, e.g. validation_failed, not_found, segregation_of_duties"},
				"message":    obj{"type": "string"},
				"fields":     obj{"type": []string{"object", "null"}, "additionalProperties": obj{"type": "string"}, "description": "Per-field validation messages keyed by JSON path"},
				"request_id": obj{"type": "string"},
			},
		}},
	}
	return obj{
		"openapi": "3.1.0",
		"info": obj{
			"title":   "Mind your Business API",
			"version": "1.0.0",
			"description": "Financial, operational, cash flow, procurement and readiness intelligence for small and medium businesses. " +
				"Amounts are integers in cents (ZAR) with the suffix _cents; ratios are basis points with the suffix _bp; quantities are decimal strings with up to 4 places. " +
				"Every figure in a report is derived from posted journal lines when it is read, and carries a drill descriptor that reproduces it.",
		},
		"servers":  []obj{{"url": "/", "description": "Same origin as the web app"}},
		"tags":     tags,
		"security": []obj{{"bearer": []string{}}, {"cookie": []string{}}},
		"paths":    paths,
		"components": obj{
			"securitySchemes": obj{
				"bearer": obj{"type": "http", "scheme": "bearer", "description": "Access token from /auth/login?tokens=body (API clients)"},
				"cookie": obj{"type": "apiKey", "in": "cookie", "name": identity.AccessCookie,
					"description": "HttpOnly session cookie set at login (browsers). Unsafe methods must also send " + identity.CSRFHeader + "."},
			},
			"responses": obj{"Error": obj{"description": "Error envelope",
				"content": obj{"application/json": obj{"schema": obj{"$ref": "#/components/schemas/Error"}}}}},
			"schemas": g.schemas,
		},
	}
}

// JSON renders the spec deterministically.
func JSON() ([]byte, error) {
	b, err := json.MarshalIndent(Spec(), "", "  ")
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

type gen struct {
	schemas         obj
	inName, outName map[reflect.Type]string
}

var pathParam = regexp.MustCompile(`\{(\w+)\}`)

func (g *gen) operation(o Op, id string) obj {
	op := obj{"operationId": id, "tags": []string{o.Tag}}
	op["summary"] = o.Summary
	if o.Summary == "" {
		op["summary"] = summary(o)
	}
	if o.Public {
		op["security"] = []obj{}
	}
	if len(o.Permissions) > 0 {
		perms := make([]string, len(o.Permissions))
		for i, p := range o.Permissions {
			perms[i] = string(p)
		}
		op["x-permissions"] = perms
		op["description"] = "Requires permission: " + strings.Join(perms, ", ") + "."
	}
	params := []obj{}
	for _, m := range pathParam.FindAllStringSubmatch(o.Path, -1) {
		s := obj{"type": "string", "format": "uuid"}
		if m[1] == "role" {
			s = obj{"type": "string", "enum": authz.Roles}
		}
		params = append(params, obj{"name": m[1], "in": "path", "required": true, "schema": s})
	}
	for _, q := range o.Query {
		var s obj
		switch q.Kind {
		case "date":
			s = obj{"type": "string", "format": "date"}
		case "uuid":
			s = obj{"type": "string", "format": "uuid"}
		case "int":
			s = obj{"type": "integer"}
		default:
			s = obj{"type": "string"}
		}
		params = append(params, obj{"name": q.Name, "in": "query", "required": false, "schema": s})
	}
	if len(params) > 0 {
		op["parameters"] = params
	}
	switch {
	case len(o.Multipart) > 0:
		props := obj{o.Multipart[0]: obj{"type": "string", "contentMediaType": "application/octet-stream"}}
		for _, f := range o.Multipart[1:] {
			props[f] = obj{"type": "string"}
		}
		op["requestBody"] = obj{"required": true, "content": obj{"multipart/form-data": obj{"schema": obj{
			"type": "object", "required": []string{o.Multipart[0]}, "properties": props}}}}
	case o.In != nil:
		op["requestBody"] = obj{"required": true, "content": obj{"application/json": obj{"schema": g.schema(o.In, true)}}}
	case o.AnyIn:
		op["requestBody"] = obj{"content": obj{"application/json": obj{"schema": obj{"type": "object"}}}}
	}
	resp := obj{"description": httpText(o.Status)}
	switch {
	case o.Binary:
		resp["content"] = obj{"application/octet-stream": obj{"schema": obj{"type": "string", "contentMediaType": "application/octet-stream"}}}
	case o.Status != 204 && o.Out != nil:
		resp["content"] = obj{"application/json": obj{"schema": g.schema(o.Out, false)}}
	}
	op["responses"] = obj{fmt.Sprint(o.Status): resp, "default": obj{"$ref": "#/components/responses/Error"}}
	return op
}

var (
	tUUID      = reflect.TypeFor[uuid.UUID]()
	tTime      = reflect.TypeFor[time.Time]()
	tDate      = reflect.TypeFor[web.Date]()
	tQty       = reflect.TypeFor[money.Qty]()
	tRaw       = reflect.TypeFor[json.RawMessage]()
	tTextMarsh = reflect.TypeFor[encoding.TextMarshaler]()
	tJSONMarsh = reflect.TypeFor[json.Marshaler]()
)

// schema returns the schema for t; named structs become components. Request schemas list no
// required fields, since what a request must carry is decided by its validation, not its type.
func (g *gen) schema(t reflect.Type, input bool) obj {
	nullable := false
	for t.Kind() == reflect.Pointer {
		t, nullable = t.Elem(), true
	}
	s := g.base(t, input)
	if nullable {
		return orNull(s)
	}
	return s
}

func orNull(s obj) obj {
	if _, ok := s["$ref"]; ok {
		return obj{"oneOf": []obj{s, {"type": "null"}}}
	}
	if ty, ok := s["type"].(string); ok {
		c := obj{}
		for k, v := range s {
			c[k] = v
		}
		c["type"] = []string{ty, "null"}
		return c
	}
	return s
}

func (g *gen) base(t reflect.Type, input bool) obj {
	switch t {
	case tUUID:
		return obj{"type": "string", "format": "uuid"}
	case tTime:
		return obj{"type": "string", "format": "date-time"}
	case tDate:
		return obj{"type": "string", "format": "date"}
	case tQty:
		return obj{"type": "string", "pattern": `^-?\d+(\.\d{1,4})?$`, "description": "Decimal quantity, up to 4 places"}
	case tRaw:
		return obj{}
	}
	if t.Kind() != reflect.Struct && (t.Implements(tTextMarsh) || reflect.PointerTo(t).Implements(tTextMarsh)) {
		return obj{"type": "string"}
	}
	switch t.Kind() {
	case reflect.String:
		if t == reflect.TypeFor[authz.Permission]() {
			return obj{"type": "string", "description": "Permission key, e.g. sales.manage"}
		}
		return obj{"type": "string"}
	case reflect.Bool:
		return obj{"type": "boolean"}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32:
		return obj{"type": "integer"}
	case reflect.Int64, reflect.Uint64:
		return obj{"type": "integer", "format": "int64"}
	case reflect.Float32, reflect.Float64:
		return obj{"type": "number"}
	case reflect.Slice, reflect.Array:
		if t.Elem().Kind() == reflect.Uint8 {
			return obj{"type": "string", "contentEncoding": "base64"}
		}
		return obj{"type": []string{"array", "null"}, "items": g.schema(t.Elem(), input)}
	case reflect.Map:
		return obj{"type": "object", "additionalProperties": g.schema(t.Elem(), input)}
	case reflect.Interface:
		return obj{}
	case reflect.Struct:
		if t.Implements(tJSONMarsh) {
			return obj{}
		}
		name := g.name(t, input)
		if name == "" {
			return g.object(t, input)
		}
		if _, done := g.schemas[name]; !done {
			g.schemas[name] = obj{} // placeholder for recursion
			g.schemas[name] = g.object(t, input)
		}
		return obj{"$ref": "#/components/schemas/" + name}
	}
	return obj{}
}

// generic names say nothing without their package, so they always carry it.
var generic = map[string]bool{"Input": true, "Line": true, "Item": true, "Result": true, "Section": true,
	"Stored": true, "Summary": true, "Transaction": true, "Account": true, "Request": true, "CreateInput": true, "UpdateInput": true}

// name gives the component name of a named, non-generic struct. Names are fixed before any
// schema is built (see plan), so adding a route never renames an existing schema unless it
// introduces a clash.
func (g *gen) name(t reflect.Type, input bool) string {
	if t.Name() == "" || strings.Contains(t.Name(), "[") {
		return ""
	}
	if input {
		return g.inName[t]
	}
	return g.outName[t]
}

type usage struct{ in, out bool }

// plan records every named struct reachable from the operations, and in which direction, then
// names them: the bare type name when it is unique, the package-prefixed name when two packages
// share it, and an Input suffix on the request copy of a type used in both directions.
func (g *gen) plan(ops []Op) {
	uses := map[reflect.Type]*usage{}
	var walk func(t reflect.Type, input bool)
	walk = func(t reflect.Type, input bool) {
		for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice || t.Kind() == reflect.Array || t.Kind() == reflect.Map {
			t = t.Elem()
		}
		if t.Kind() != reflect.Struct || special(t) {
			return
		}
		if t.Name() != "" && !strings.Contains(t.Name(), "[") {
			u := uses[t]
			if u == nil {
				u = &usage{}
				uses[t] = u
			}
			if (input && u.in) || (!input && u.out) {
				return
			}
			u.in, u.out = u.in || input, u.out || !input
		}
		for i := range t.NumField() {
			if f := t.Field(i); f.IsExported() || f.Anonymous {
				walk(f.Type, input)
			}
		}
	}
	for _, o := range ops {
		if o.In != nil {
			walk(o.In, true)
		}
		if o.Out != nil {
			walk(o.Out, false)
		}
	}
	types := make([]reflect.Type, 0, len(uses))
	byName := map[string]int{}
	for t := range uses {
		types = append(types, t)
		byName[t.Name()]++
	}
	sort.Slice(types, func(i, j int) bool {
		return types[i].PkgPath()+"."+types[i].Name() < types[j].PkgPath()+"."+types[j].Name()
	})
	base := map[reflect.Type]string{}
	for _, t := range types {
		n := t.Name()
		if byName[n] > 1 || generic[n] {
			pkg := t.PkgPath()[strings.LastIndex(t.PkgPath(), "/")+1:]
			n = upperFirst(pkg) + n
		}
		base[t] = n
	}
	owner := map[string]reflect.Type{}
	for _, t := range types {
		if other, clash := owner[base[t]]; clash {
			panic(fmt.Sprintf("apidoc: %s.%s and %s.%s would share the schema name %s; rename one",
				other.PkgPath(), other.Name(), t.PkgPath(), t.Name(), base[t]))
		}
		owner[base[t]] = t
	}
	taken := map[string]bool{}
	for _, t := range types {
		if uses[t].out {
			g.outName[t] = base[t]
			taken[base[t]] = true
		}
	}
	for _, t := range types {
		if !uses[t].in {
			continue
		}
		n := base[t]
		if uses[t].out {
			n += "Input"
		}
		for taken[n] {
			n += "Body"
		}
		g.inName[t] = n
		taken[n] = true
	}
}

func special(t reflect.Type) bool {
	switch t {
	case tUUID, tTime, tDate, tQty, tRaw:
		return true
	}
	return t.Implements(tJSONMarsh) || reflect.PointerTo(t).Implements(tTextMarsh)
}

func (g *gen) object(t reflect.Type, input bool) obj {
	props := obj{}
	required := []string{}
	g.fields(t, input, props, &required)
	o := obj{"type": "object", "properties": props}
	if len(required) > 0 {
		sort.Strings(required)
		o["required"] = required
	}
	return o
}

func (g *gen) fields(t reflect.Type, input bool, props obj, required *[]string) {
	for i := range t.NumField() {
		f := t.Field(i)
		tag := f.Tag.Get("json")
		if tag == "-" {
			continue
		}
		name, opts, _ := strings.Cut(tag, ",")
		if f.Anonymous && name == "" {
			ft := f.Type
			if ft.Kind() == reflect.Pointer {
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.Struct {
				g.fields(ft, input, props, required)
				continue
			}
		}
		if !f.IsExported() {
			continue
		}
		if name == "" {
			name = f.Name
		}
		s := g.schema(f.Type, input)
		if d := describe(name); d != "" {
			if _, isRef := s["$ref"]; !isRef {
				c := obj{}
				for k, v := range s {
					c[k] = v
				}
				c["description"] = d
				s = c
			}
		}
		props[name] = s
		omit := slices.Contains(strings.Split(opts, ","), "omitempty") || slices.Contains(strings.Split(opts, ","), "omitzero")
		if !input && !omit {
			*required = append(*required, name)
		}
	}
}

func describe(name string) string {
	switch {
	case strings.HasSuffix(name, "_cents"):
		return "Amount in cents (ZAR)"
	case strings.HasSuffix(name, "_bp"):
		return "Basis points: 10000 = 100%"
	}
	return ""
}

func httpText(status int) string {
	switch status {
	case 200:
		return "OK"
	case 201:
		return "Created"
	case 202:
		return "Accepted"
	case 204:
		return "No content"
	}
	return fmt.Sprint(status)
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	r := []rune(s)
	r[0] = unicode.ToUpper(r[0])
	return string(r)
}

func lowerFirst(s string) string {
	if s == "" {
		return s
	}
	r := []rune(s)
	r[0] = unicode.ToLower(r[0])
	return string(r)
}

var bareVerbs = map[string]bool{"list": true, "get": true, "create": true, "update": true, "delete": true,
	"submit": true, "approve": true, "reject": true, "cancel": true, "close": true, "post": true, "void": true,
	"accept": true, "send": true, "reverse": true, "download": true, "unmatch": true, "exclude": true, "include": true}

// summary names the operation: the handler's own name, plus the resource when the handler is a
// bare verb such as list or approve.
func summary(o Op) string {
	if !bareVerbs[o.Handler] {
		return sentence(o.Handler)
	}
	segs := strings.Split(strings.Trim(o.Path, "/"), "/")
	res := ""
	for i := len(segs) - 1; i >= 0; i-- {
		if !strings.HasPrefix(segs[i], "{") && segs[i] != o.Handler {
			res = segs[i]
			break
		}
	}
	res = strings.ReplaceAll(res, "-", " ")
	single := strings.HasSuffix(o.Path, "}") || o.Handler != "list"
	if single && o.Handler != "list" {
		switch {
		case strings.HasSuffix(res, "ies"):
			res = strings.TrimSuffix(res, "ies") + "y"
		case strings.HasSuffix(res, "ses"):
			res = strings.TrimSuffix(res, "es")
		case strings.HasSuffix(res, "s"):
			res = strings.TrimSuffix(res, "s")
		}
	}
	return upperFirst(o.Handler) + " " + res
}

// sentence turns a handler name like createCustomer into "Create customer".
func sentence(h string) string {
	var b strings.Builder
	for i, r := range h {
		if i > 0 && unicode.IsUpper(r) {
			b.WriteByte(' ')
			r = unicode.ToLower(r)
		}
		b.WriteRune(r)
	}
	return upperFirst(b.String())
}
