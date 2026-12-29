import { AUDIT_LOGS_MIGRATION_SQL } from "./scaffold-templates.ts";

export const GATE_2B_GO_FILES: Readonly<Record<string, string>> = {
  "internal/shared/config/env.go": `package config

import (
	"fmt"
	"os"
	"strings"
)

// Config holds fail-fast validated runtime settings with Layer B production safeguards (Gate 2B, Layer 11).
type Config struct {
	AppEnv         string
	ListenAddr     string
	DatabaseEngine string
	DatabaseURL    string
	SessionSecret  string
}

// Load validates all mandatory environment variables at startup.
func Load() (Config, error) {
	return LoadFromEnv()
}

// LoadFromEnv validates required env vars fail-fast and enforces TLS in production.
func LoadFromEnv() (Config, error) {
	appEnv := strings.TrimSpace(os.Getenv("APP_ENV"))
	if appEnv == "" {
		appEnv = "development"
	}
	if appEnv != "development" && appEnv != "test" && appEnv != "production" {
		return Config{}, fmt.Errorf("invalid APP_ENV %q", appEnv)
	}
	addr := strings.TrimSpace(os.Getenv("LISTEN_ADDR"))
	if addr == "" {
		addr = ":8080"
	}
	engine := strings.ToLower(strings.TrimSpace(os.Getenv("DATABASE_ENGINE")))
	if engine == "" {
		engine = "postgresql"
	}
	secret := strings.TrimSpace(os.Getenv("SESSION_SECRET"))
	if secret == "" {
		return Config{}, fmt.Errorf("missing required env SESSION_SECRET")
	}
	if appEnv == "production" && len(secret) < 32 {
		return Config{}, fmt.Errorf("production SESSION_SECRET must be at least 32 characters")
	}
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if engine != "none" && dsn == "" {
		return Config{}, fmt.Errorf("missing required env DATABASE_URL")
	}
	if err := validateProdDSN(appEnv, engine, dsn); err != nil {
		return Config{}, err
	}
	return Config{AppEnv: appEnv, ListenAddr: addr, DatabaseEngine: engine, DatabaseURL: dsn, SessionSecret: secret}, nil
}

func validateProdDSN(appEnv, engine, dsn string) error {
	if appEnv != "production" || engine == "none" {
		return nil
	}
	lower := strings.ToLower(dsn)
	switch engine {
	case "postgresql":
		if os.Getenv("ALLOW_INSECURE_DB_TLS") != "true" &&
			!strings.Contains(lower, "sslmode=verify-full") &&
			!strings.Contains(lower, "sslmode=require") {
			return fmt.Errorf("production PostgreSQL DATABASE_URL must enforce sslmode=verify-full or require")
		}
		if os.Getenv("ALLOW_DB_SUPERUSER") != "true" &&
			(strings.HasPrefix(lower, "postgres://postgres:") || strings.HasPrefix(lower, "postgresql://postgres:")) {
			return fmt.Errorf("production PostgreSQL DATABASE_URL must not use superuser 'postgres' role")
		}
	case "mysql":
		if !strings.Contains(lower, "tls=true") && !strings.Contains(lower, "ssl-mode=verify") {
			return fmt.Errorf("production MySQL DATABASE_URL must enforce TLS")
		}
	case "mongodb":
		if !strings.HasPrefix(lower, "mongodb+srv://") && !strings.Contains(lower, "tls=true") {
			return fmt.Errorf("production MongoDB DATABASE_URL must enforce TLS")
		}
	case "sqlite":
		if strings.Contains(lower, "/tmp/") || strings.Contains(lower, ":memory:") {
			return fmt.Errorf("production SQLite DATABASE_URL must not use ephemeral /tmp/ or :memory:")
		}
	default:
		return fmt.Errorf("unsupported DATABASE_ENGINE %q", engine)
	}
	return nil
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
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
)

var ErrCircuitOpen = errors.New("upstream circuit breaker open")

// ValidateOutboundURL blocks non-HTTP(S) schemes and private/loopback/metadata hosts (SSRF guard).
func ValidateOutboundURL(rawURL string, allowPrivate bool) error {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return fmt.Errorf("ssrf guard blocked disallowed scheme %q", parsed.Scheme)
	}
	if allowPrivate {
		return nil
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return fmt.Errorf("ssrf guard blocked local host %q", host)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() || addr.IsUnspecified() {
			return fmt.Errorf("ssrf guard blocked private/loopback address %q", host)
		}
	}
	return nil
}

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
