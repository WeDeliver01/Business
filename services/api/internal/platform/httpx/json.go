package httpx

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

const maxJSONBody = 2 << 20

// Decode reads a JSON body strictly: unknown fields, trailing data and oversized bodies fail.
// If v has a Validate() map[string]string method its result is checked too.
func Decode(r *http.Request, v any) error {
	if ct := r.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(ct, "application/json") {
		return E(http.StatusUnsupportedMediaType, "unsupported_media_type", "send application/json")
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, maxJSONBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		if errors.Is(err, io.EOF) {
			return BadRequest("empty_body", "request body is empty")
		}
		var ute *json.UnmarshalTypeError
		if errors.As(err, &ute) {
			return Invalid(map[string]string{ute.Field: "has the wrong type"})
		}
		return BadRequest("invalid_json", "%s", strings.TrimPrefix(err.Error(), "json: "))
	}
	if dec.More() {
		return BadRequest("invalid_json", "unexpected data after the JSON body")
	}
	if val, ok := v.(interface{ Validate() map[string]string }); ok {
		if fields := val.Validate(); len(fields) > 0 {
			return Invalid(fields)
		}
	}
	return nil
}

// JSON writes v with status.
func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

// List is the envelope for every collection response.
type List[T any] struct {
	Data []T `json:"data"`
}

// Fail writes err as the standard error envelope.
func Fail(w http.ResponseWriter, r *http.Request, err error) {
	ae := toAPIError(r.Context(), err)
	status := ae.Status
	if status == 0 {
		status = http.StatusInternalServerError
	}
	JSON(w, status, map[string]any{"error": map[string]any{
		"code": ae.Code, "message": ae.Message, "fields": ae.Fields, "request_id": RequestID(r.Context()),
	}})
}

// Respond writes v with status, or the error envelope when err is set.
func Respond(w http.ResponseWriter, r *http.Request, status int, v any, err error) {
	if err != nil {
		Fail(w, r, err)
		return
	}
	JSON(w, status, v)
}
