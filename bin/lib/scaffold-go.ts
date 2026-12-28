import { AUDIT_LOGS_MIGRATION_SQL } from "./scaffold-templates.ts";

export const GATE_2B_GO_FILES: Readonly<Record<string, string>> = {
  "internal/shared/config/env.go": `package config

import (
	"errors"
	"os"
	"strings"
)

// Config holds fail-fast validated runtime settings (Gate 2B, Layer 11).
type Config struct {
	AppEnv        string
	ListenAddr    string
	DatabaseURL   string
	SessionSecret string
}

func requireEnv(key string) (string, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return "", errors.New("missing required environment variable: " + key)
	}
	return v, nil
}

// Load validates all mandatory environment variables at startup.
func Load() (Config, error) {
	dbURL, err := requireEnv("DATABASE_URL")
	if err != nil {
		return Config{}, err
	}
	secret, err := requireEnv("SESSION_SECRET")
	if err != nil {
		return Config{}, err
	}
	addr := strings.TrimSpace(os.Getenv("LISTEN_ADDR"))
	if addr == "" {
		addr = ":8080"
	}
	appEnv := strings.TrimSpace(os.Getenv("APP_ENV"))
	if appEnv == "" {
		appEnv = "development"
	}
	return Config{AppEnv: appEnv, ListenAddr: addr, DatabaseURL: dbURL, SessionSecret: secret}, nil
}
`,
  "internal/shared/auth/context.go": `package auth

import (
	"context"
	"errors"
)

var (
	ErrUnauthorized = errors.New("authentication required")
	ErrForbidden    = errors.New("insufficient permissions")
)

// ActorContext is the immutable IAM identity passed from middleware to application services.
type ActorContext struct {
	ActorID     string
	TenantID    string
	RequestID   string
	Permissions map[string]struct{}
}

type actorCtxKey struct{}

func WithActor(ctx context.Context, actor ActorContext) context.Context {
	return context.WithValue(ctx, actorCtxKey{}, actor)
}

func FromContext(ctx context.Context) (ActorContext, bool) {
	actor, ok := ctx.Value(actorCtxKey{}).(ActorContext)
	return actor, ok
}

func HasPermission(actor *ActorContext, permission string) bool {
	if actor == nil {
		return false
	}
	_, ok := actor.Permissions[permission]
	return ok
}

func RequirePermission(actor *ActorContext, permission string) error {
	if actor == nil {
		return ErrUnauthorized
	}
	if !HasPermission(actor, permission) {
		return ErrForbidden
	}
	return nil
}
`,
  "internal/shared/logger/logger.go": `package logger

import (
	"context"
	"log/slog"
	"os"
)

type ctxKey string

const requestIDKey ctxKey = "request_id"

// NewJSONLogger returns a structured JSON logger for production Go services.
func NewJSONLogger(level slog.Level) *slog.Logger {
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level}))
}

// WithRequestID stores a correlation ID on context without leaking PII.
func WithRequestID(ctx context.Context, reqID string) context.Context {
	return context.WithValue(ctx, requestIDKey, reqID)
}

// FromContext attaches the correlation request_id attribute when present.
func FromContext(ctx context.Context, base *slog.Logger) *slog.Logger {
	if reqID, ok := ctx.Value(requestIDKey).(string); ok && reqID != "" {
		return base.With(slog.String("request_id", reqID))
	}
	return base
}
`,
  "internal/shared/observability/telemetry.go": `package observability

import (
	"encoding/json"
	"net/http"
	"time"
)

// HealthzHandler exposes a standard liveness probe with private no-store cache headers (Gate 2B, Layer 8).
func HealthzHandler(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"status":    "ok",
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	})
}
`,
  "internal/shared/errors/errors.go": `package errors

import "fmt"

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

func New(code, message string, httpStatus int, cause error) *AppError {
	return &AppError{Code: code, Message: message, HTTPStatus: httpStatus, Cause: cause}
}
`,
  "internal/transport/middleware/security.go": `package middleware

import "net/http"

// SecurityHeaders enforces the 4 mandatory baseline headers on all Go HTTP responses (Gate 2B, Layer 2).
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		if h.Get("Content-Security-Policy") == "" {
			h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		}
		next.ServeHTTP(w, r)
	})
}
`,
  "internal/shared/http/server.go": `package httpserver

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// RunWithGracefulShutdown starts an HTTP server with safe timeouts and SIGTERM draining.
func RunWithGracefulShutdown(ctx context.Context, addr string, handler http.Handler, log *slog.Logger) error {
	srv := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	sigCtx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func(ctx context.Context) {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		errCh <- srv.Shutdown(shutdownCtx)
	}(sigCtx)

	log.Info("http server listening", slog.String("addr", addr))
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return <-errCh
}
`,
  "internal/shared/http/resilience.go": `package httpserver

import (
	"context"
	"errors"
	"math/rand/v2"
	"net/http"
	"sync"
	"time"
)

var ErrCircuitOpen = errors.New("upstream circuit breaker open")

// CircuitBreaker guards external HTTP/LLM dependencies against cascading failures.
type CircuitBreaker struct {
	mu        sync.Mutex
	failures  int
	openedAt  time.Time
	threshold int
	cooldown  time.Duration
}

func NewCircuitBreaker(threshold int, cooldown time.Duration) *CircuitBreaker {
	return &CircuitBreaker{threshold: threshold, cooldown: cooldown}
}

func (cb *CircuitBreaker) Allow() bool {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	return cb.failures < cb.threshold || time.Since(cb.openedAt) >= cb.cooldown
}

func (cb *CircuitBreaker) RecordSuccess() {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	cb.failures = 0
}

func (cb *CircuitBreaker) RecordFailure() {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	cb.failures++
	if cb.failures >= cb.threshold {
		cb.openedAt = time.Now()
	}
}

// DoWithRetry executes an outbound HTTP request with context timeout, backoff, and jitter.
func DoWithRetry(ctx context.Context, client *http.Client, req *http.Request, maxRetries int) (*http.Response, error) {
	var lastErr error
	for attempt := 0; attempt <= maxRetries; attempt++ {
		resp, err := client.Do(req.Clone(ctx))
		if err == nil && resp.StatusCode < 500 {
			return resp, nil
		}
		if resp != nil {
			_ = resp.Body.Close()
		}
		lastErr = err
		if attempt == maxRetries {
			break
		}
		backoff := time.Duration(150<<attempt)*time.Millisecond + time.Duration(rand.IntN(75))*time.Millisecond
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(backoff):
		}
	}
	return nil, lastErr
}
`,
  "shared/database/migrations/0000_audit_logs_partitioned.sql": AUDIT_LOGS_MIGRATION_SQL,
  ".golangci.yml": `version: "2"
linters:
  enable:
    - errcheck
    - govet
    - staticcheck
    - bodyclose
    - noctx
    - gocognit
    - gosec
    - errorlint
    - exhaustive
    - sqlclosecheck
    - rowserrcheck
  settings:
    gocognit:
      min-complexity: 15
issues:
  max-issues-per-linter: 0
  max-same-issues: 0
`,
};
