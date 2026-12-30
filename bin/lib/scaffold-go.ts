import { AUDIT_LOGS_MIGRATION_SQL } from "./scaffold-templates.ts";

export const GATE_2B_GO_FILES: Readonly<Record<string, string>> = {
  "internal/shared/events/bus.go": `package events

import (
	"context"
	"sync"
	"time"
)

// Event represents a versioned domain event for decoupled inter-module side effects.
type Event struct {
	Name       string
	Version    int
	OccurredAt time.Time
	RequestID  string
	Payload    any
}

// Handler consumes a published domain event.
type Handler func(ctx context.Context, evt Event) error

// Bus provides thread-safe in-process domain event pub/sub.
type Bus struct {
	mu       sync.RWMutex
	handlers map[string][]Handler
}

// NewBus returns an initialized Event Bus.
func NewBus() *Bus {
	return &Bus{handlers: make(map[string][]Handler)}
}

// Subscribe registers a handler for the given event name.
func (b *Bus) Subscribe(name string, h Handler) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.handlers[name] = append(b.handlers[name], h)
}

// Publish dispatches an event sequentially to all registered handlers.
func (b *Bus) Publish(ctx context.Context, evt Event) error {
	b.mu.RLock()
	list := append([]Handler(nil), b.handlers[evt.Name]...)
	b.mu.RUnlock()
	for _, h := range list {
		if err := h(ctx, evt); err != nil {
			return err
		}
	}
	return nil
}
`,
  "internal/shared/cache/port.go": `package cache

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// Port defines the opt-in cache contract requiring positive TTL on every write (Layer 9).
type Port interface {
	Get(ctx context.Context, key string) ([]byte, bool, error)
	Set(ctx context.Context, key string, value []byte, ttl time.Duration) error
	Delete(ctx context.Context, key string) error
}

// BuildKey formats a namespaced multi-tenant cache key.
func BuildKey(version int, tenantID, module, entity, id string) string {
	tenant := strings.TrimSpace(tenantID)
	if tenant == "" {
		tenant = "global"
	}
	return fmt.Sprintf("v%d:t:%s:m:%s:%s:%s", version, tenant, module, entity, id)
}
`,
  "internal/shared/config/env.go": `package config

import (
	"fmt"
	"os"
	"strings"
)

// Config holds fail-fast validated runtime settings with Layer B staging/production safeguards (Gate 2B, Layer 11).
type Config struct {
	AppEnv         string
	ListenAddr     string
	DatabaseEngine string
	DatabaseURL    string
	SessionSecret  string
	AllowedOrigins []string
}

var localDBHosts = map[string]bool{
	"localhost": true,
	"127.0.0.1": true,
	"::1":       true,
	"db":        true,
	"db-test":   true,
	"postgres":  true,
	"mysql":     true,
	"mongo":     true,
	"mongodb":   true,
}

// Load validates all mandatory environment variables at startup.
func Load() (Config, error) {
	return LoadFromEnv()
}

// LoadFromEnv validates required env vars fail-fast and enforces TLS and env segregation.
func LoadFromEnv() (Config, error) {
	appEnv := strings.TrimSpace(os.Getenv("APP_ENV"))
	if appEnv == "" {
		appEnv = "development"
	}
	if appEnv != "development" && appEnv != "staging" && appEnv != "test" && appEnv != "production" {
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
	isStrict := appEnv == "production" || appEnv == "staging"
	if isStrict && len(secret) < 32 {
		return Config{}, fmt.Errorf("production/staging SESSION_SECRET must be at least 32 characters")
	}
	dsn := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if engine != "none" && dsn == "" {
		return Config{}, fmt.Errorf("missing required env DATABASE_URL")
	}
	if err := validateProdDSN(appEnv, engine, dsn); err != nil {
		return Config{}, err
	}
	origins := parseAllowedOrigins(os.Getenv("ALLOWED_ORIGINS"), isStrict)
	if isStrict {
		for _, o := range origins {
			if o == "*" {
				return Config{}, fmt.Errorf("production/staging ALLOWED_ORIGINS must not contain wildcard '*'")
			}
		}
	}
	return Config{
		AppEnv:         appEnv,
		ListenAddr:     addr,
		DatabaseEngine: engine,
		DatabaseURL:    dsn,
		SessionSecret:  secret,
		AllowedOrigins: origins,
	}, nil
}

func parseAllowedOrigins(raw string, _ bool) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func validateNonProdDSN(appEnv, engine, dsn string) error {
	if engine == "sqlite" {
		return nil
	}
	idx := strings.Index(dsn, "@")
	if idx == -1 {
		return nil
	}
	rest := dsn[idx+1:]
	if slash := strings.IndexAny(rest, "/?"); slash != -1 {
		rest = rest[:slash]
	}
	if colon := strings.LastIndex(rest, ":"); colon != -1 && !strings.HasSuffix(rest, "]") {
		rest = rest[:colon]
	}
	host := strings.ToLower(strings.Trim(rest, "[]"))
	if host != "" && !localDBHosts[host] && !strings.HasSuffix(host, ".local") && !strings.HasSuffix(host, ".localhost") {
		return fmt.Errorf("refusing non-local database host %q when APP_ENV=%s", host, appEnv)
	}
	return nil
}

func validateProdDSN(appEnv, engine, dsn string) error {
	if engine == "none" {
		return nil
	}
	if appEnv == "development" || appEnv == "test" {
		return validateNonProdDSN(appEnv, engine, dsn)
	}
	lower := strings.ToLower(dsn)
	switch engine {
	case "postgresql":
		if !strings.Contains(lower, "sslmode=verify-full") && !strings.Contains(lower, "sslmode=require") {
			return fmt.Errorf("production/staging PostgreSQL DATABASE_URL must enforce sslmode=verify-full or require")
		}
		if strings.HasPrefix(lower, "postgres://postgres:") || strings.HasPrefix(lower, "postgresql://postgres:") {
			return fmt.Errorf("production/staging PostgreSQL DATABASE_URL must not use superuser 'postgres' role")
		}
	case "mysql":
		if !strings.Contains(lower, "tls=true") && !strings.Contains(lower, "ssl-mode=verify") {
			return fmt.Errorf("production/staging MySQL DATABASE_URL must enforce TLS")
		}
	case "mongodb":
		if !strings.HasPrefix(lower, "mongodb+srv://") && !strings.Contains(lower, "tls=true") {
			return fmt.Errorf("production/staging MongoDB DATABASE_URL must enforce TLS")
		}
	case "sqlite":
		if strings.Contains(lower, "/tmp/") || strings.Contains(lower, ":memory:") {
			return fmt.Errorf("production/staging SQLite DATABASE_URL must not use ephemeral /tmp/ or :memory:")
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
	"regexp"
	"strings"
)

type ctxKey string

const requestIDKey ctxKey = "request_id"

var (
	redactedKeys = map[string]bool{
		"password":       true,
		"token":          true,
		"secret":         true,
		"authorization":  true,
		"cookie":         true,
		"email":          true,
		"database_url":   true,
		"dsn":            true,
		"pgpassword":     true,
		"mysql_pwd":      true,
		"api_key":        true,
		"apikey":         true,
		"private_key":    true,
		"access_token":   true,
		"refresh_token":  true,
		"encryption_key": true,
	}
	uriCredRe  = regexp.MustCompile("(?i)(?:postgres(?:ql)?|mysql|mongodb(?:\\\\+srv)?)://[^:\\\\s]+:[^@\\\\s]+@")
	bearerRe   = regexp.MustCompile("(?i)Bearer\\\\s+[A-Za-z0-9._~+/-]+=*")
	jwtRe      = regexp.MustCompile("eyJ[A-Za-z0-9_-]{8,}\\\\.[A-Za-z0-9_-]{8,}\\\\.[A-Za-z0-9_-]{8,}")
	apiKeyRe   = regexp.MustCompile("(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})")
	ctrlCharRe = regexp.MustCompile("[\\\\r\\\\n\\\\x00-\\\\x1f\\\\x7f]+")
)

func scrubString(s string) string {
	s = ctrlCharRe.ReplaceAllString(s, " ")
	s = uriCredRe.ReplaceAllString(s, "scheme://[REDACTED]@")
	s = bearerRe.ReplaceAllString(s, "Bearer [REDACTED]")
	s = jwtRe.ReplaceAllString(s, "[REDACTED_JWT]")
	s = apiKeyRe.ReplaceAllString(s, "[REDACTED_KEY]")
	return strings.TrimSpace(s)
}

// NewJSONLogger returns a structured JSON logger with PII/secret redaction and log-injection protection.
func NewJSONLogger(level slog.Level) *slog.Logger {
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			if redactedKeys[strings.ToLower(a.Key)] {
				return slog.String(a.Key, "[REDACTED]")
			}
			if a.Value.Kind() == slog.KindString {
				return slog.String(a.Key, scrubString(a.Value.String()))
			}
			return a
		},
	}))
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

import (
	"encoding/json"
	stderrors "errors"
	"fmt"
	"net/http"
)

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

// MapPgSQLState maps PostgreSQL SQLSTATE codes to typed AppError values.
func MapPgSQLState(code, constraint string, cause error) *AppError {
	switch code {
	case "23505":
		return New("CONFLICT", "Record already exists", http.StatusConflict, cause)
	case "23P01":
		return New("DB_EXCLUSION", "Database exclusion constraint violated: "+constraint, http.StatusConflict, cause)
	case "23502":
		return New("DB_NOT_NULL", "Required database field missing", http.StatusBadRequest, cause)
	case "23503", "23514":
		return New("DB_CONSTRAINT", "Database integrity constraint violated", http.StatusBadRequest, cause)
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
  "internal/modules/core/session.go": `package core

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"time"
)

// SessionRecord stores hashed session tokens with idle and absolute TTLs (Gate 2B, Layer 7).
type SessionRecord struct {
	TokenHash         string
	ActorID           string
	TenantID          string
	CreatedAt         time.Time
	LastSeenAt        time.Time
	IdleTimeout       time.Duration
	AbsoluteExpiresAt time.Time
}

// HashSessionToken hashes a raw opaque session token with SHA-256 before persistence.
func HashSessionToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// NewSessionToken generates a CSPRNG opaque token and its SHA-256 digest.
func NewSessionToken() (string, string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	raw := base64.RawURLEncoding.EncodeToString(buf)
	return raw, HashSessionToken(raw), nil
}

// IsActive returns true only if neither idle nor absolute TTL has elapsed.
func (s SessionRecord) IsActive(now time.Time) bool {
	if !now.Before(s.AbsoluteExpiresAt) {
		return false
	}
	return now.Sub(s.LastSeenAt) < s.IdleTimeout
}

// BuildSessionCookie builds an HttpOnly/SameSite/Secure session cookie with __Host- prefix in prod.
func BuildSessionCookie(rawToken string, isProd bool, maxAgeSeconds int) *http.Cookie {
	name := "session"
	if isProd {
		name = "__Host-session"
	}
	return &http.Cookie{
		Name:     name,
		Value:    rawToken,
		Path:     "/",
		MaxAge:   maxAgeSeconds,
		HttpOnly: true,
		Secure:   isProd,
		SameSite: http.SameSiteLaxMode,
	}
}
`,
  "internal/transport/middleware/security.go": `package middleware

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// SecurityHeaders enforces baseline headers, HSTS, CORS allowlist & CSRF checks (Gate 2B, Layer 2).
func SecurityHeaders(isProd bool, allowedOrigins []string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("X-Frame-Options", "DENY")
			h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
			if h.Get("Content-Security-Policy") == "" {
				h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
			}
			if isProd {
				h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
			}
			origin := r.Header.Get("Origin")
			if origin != "" && slices.Contains(allowedOrigins, origin) {
				h.Set("Access-Control-Allow-Origin", origin)
				h.Set("Access-Control-Allow-Credentials", "true")
				h.Set("Vary", "Origin")
			}
			isMutating := r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch || r.Method == http.MethodDelete
			if isMutating && !strings.HasPrefix(r.URL.Path, "/api/webhooks/") {
				if origin != "" && !slices.Contains(allowedOrigins, origin) {
					http.Error(w, "Forbidden: CSRF origin mismatch", http.StatusForbidden)
					return
				}
				if fetchSite := r.Header.Get("Sec-Fetch-Site"); origin == "" && fetchSite != "" && fetchSite != "same-origin" && fetchSite != "none" {
					http.Error(w, "Forbidden: cross-site request blocked", http.StatusForbidden)
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// RecoverAndMapErrors catches panics and returns sanitized JSON without stack traces.
func RecoverAndMapErrors(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if rec := recover(); rec != nil {
					log.Error("recovered http panic", slog.String("path", r.URL.Path))
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusInternalServerError)
					_ = json.NewEncoder(w).Encode(map[string]any{
						"error": map[string]string{"code": "INTERNAL_ERROR", "message": "Unexpected error"},
					})
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}

// RateLimit applies a bounded per-client fixed-window limiter for auth and AI endpoints.
func RateLimit(maxRequests int, window time.Duration) func(http.Handler) http.Handler {
	type bucket struct {
		count   int
		resetAt time.Time
	}
	var mu sync.Mutex
	buckets := make(map[string]bucket)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := r.RemoteAddr
			now := time.Now()
			mu.Lock()
			b, ok := buckets[key]
			if !ok || now.After(b.resetAt) {
				b = bucket{count: 0, resetAt: now.Add(window)}
			}
			b.count++
			buckets[key] = b
			allowed := b.count <= maxRequests
			mu.Unlock()
			if !allowed {
				w.Header().Set("Retry-After", "60")
				http.Error(w, "Too Many Requests", http.StatusTooManyRequests)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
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

func isIdempotentRequest(req *http.Request) bool {
	if req.Body != nil && req.GetBody == nil {
		return false
	}
	switch strings.ToUpper(req.Method) {
	case "", http.MethodGet, http.MethodHead, http.MethodPut, http.MethodDelete, http.MethodOptions:
		return true
	default:
		return req.Header.Get("Idempotency-Key") != ""
	}
}

func cloneRetryRequest(ctx context.Context, req *http.Request, attempt int) (*http.Request, error) {
	cloned := req.Clone(ctx)
	if attempt > 0 && req.GetBody != nil {
		body, err := req.GetBody()
		if err != nil {
			return nil, err
		}
		cloned.Body = body
	}
	return cloned, nil
}

// DoWithRetry executes an outbound HTTP request with context timeout, backoff, and jitter.
// Non-idempotent requests (e.g. POST/PATCH without Idempotency-Key) execute at most once.
func DoWithRetry(ctx context.Context, client *http.Client, req *http.Request, maxRetries int) (*http.Response, error) {
	if !isIdempotentRequest(req) {
		maxRetries = 0
	}
	var lastErr error
	for attempt := 0; attempt <= maxRetries; attempt++ {
		cloned, cloneErr := cloneRetryRequest(ctx, req, attempt)
		if cloneErr != nil {
			return nil, cloneErr
		}
		resp, err := client.Do(cloned)
		if err == nil && resp.StatusCode != http.StatusTooManyRequests && resp.StatusCode < 500 {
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
