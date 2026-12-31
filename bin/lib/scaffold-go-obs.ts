export const GATE_2B_GO_OBS_FILES: Readonly<Record<string, string>> = {
  "internal/shared/observability/telemetry.go": `package observability

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"
)

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func newRequestID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "req-fallback"
	}
	return hex.EncodeToString(buf)
}

// RequestLoggingMiddleware attaches X-Request-Id and logs structured JSON latency per request.
func RequestLoggingMiddleware(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reqID := r.Header.Get("X-Request-Id")
			if reqID == "" {
				reqID = newRequestID()
			}
			w.Header().Set("X-Request-Id", reqID)
			rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
			startedAt := time.Now()
			next.ServeHTTP(rec, r)
			log.Info("http request completed",
				slog.String("request_id", reqID),
				slog.String("method", r.Method),
				slog.String("path", r.URL.Path),
				slog.Int("status", rec.status),
				slog.Int64("duration_ms", time.Since(startedAt).Milliseconds()),
			)
		})
	}
}

// NewHealthzHandler exposes a liveness and optional readiness probe with a 2s timeout (Gate 2B, Layer 8).
func NewHealthzHandler(checkReadiness func(context.Context) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "private, no-store")
		ts := time.Now().UTC().Format(time.RFC3339)
		if checkReadiness != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			defer cancel()
			if err := checkReadiness(ctx); err != nil {
				w.WriteHeader(http.StatusServiceUnavailable)
				_ = json.NewEncoder(w).Encode(map[string]string{
					"status":    "degraded",
					"readiness": "fail",
					"timestamp": ts,
				})
				return
			}
		}
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]string{
			"status":    "ok",
			"readiness": "ok",
			"timestamp": ts,
		})
	}
}

// HealthzHandler exposes a default liveness probe handler (Gate 2B, Layer 8).
func HealthzHandler(w http.ResponseWriter, r *http.Request) {
	NewHealthzHandler(nil)(w, r)
}
`,
  "internal/shared/errors/errors.go": `package errors

import (
	"encoding/json"
	stderrors "errors"
	"fmt"
	"net/http"
)

var constraintMessages = map[string]string{}

// AppError represents a typed domain/application error with explicit HTTP mapping.
type AppError struct {
	Code       string
	Message    string
	HTTPStatus int
	Cause      error
}

func (e *AppError) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s: %s: %v", e.Code, e.Message, e.Cause)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func (e *AppError) Unwrap() error {
	return e.Cause
}

// PublicPayload returns client-safe error fields without exposing Cause or stack traces.
func (e *AppError) PublicPayload() map[string]string {
	return map[string]string{
		"code":    e.Code,
		"message": e.Message,
	}
}

func New(code, message string, httpStatus int, cause error) *AppError {
	return &AppError{Code: code, Message: message, HTTPStatus: httpStatus, Cause: cause}
}

// MapPgSQLState maps PostgreSQL SQLSTATE codes to typed AppError values without leaking schema identifiers.
func MapPgSQLState(code, constraint string, cause error) *AppError {
	custom := constraintMessages[constraint]
	switch code {
	case "23505":
		if custom == "" {
			custom = "Record already exists"
		}
		return New("CONFLICT", custom, http.StatusConflict, cause)
	case "23P01":
		if custom == "" {
			custom = "Database exclusion constraint violated"
		}
		return New("DB_EXCLUSION", custom, http.StatusConflict, cause)
	case "23502":
		if custom == "" {
			custom = "Required database field missing"
		}
		return New("DB_NOT_NULL", custom, http.StatusBadRequest, cause)
	case "23503", "23514":
		if custom == "" {
			custom = "Database integrity constraint violated"
		}
		return New("DB_CONSTRAINT", custom, http.StatusBadRequest, cause)
	case "40001", "40P01":
		return New("DB_RETRYABLE", "Transient database contention; retry operation", http.StatusServiceUnavailable, cause)
	default:
		return nil
	}
}

// WriteHTTPError serializes an AppError (or sanitized 500 fallback) as JSON.
func WriteHTTPError(w http.ResponseWriter, err error) {
	w.Header().Set("Content-Type", "application/json")
	var appErr *AppError
	if stderrors.As(err, &appErr) {
		w.WriteHeader(appErr.HTTPStatus)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": appErr.PublicPayload()})
		return
	}
	w.WriteHeader(http.StatusInternalServerError)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error": map[string]string{"code": "INTERNAL_ERROR", "message": "Unexpected error"},
	})
}
`,
};
