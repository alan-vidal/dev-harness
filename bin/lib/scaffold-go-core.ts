export const GATE_2B_GO_CORE_FILES: Readonly<Record<string, string>> = {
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
	uriCredRe  = regexp.MustCompile("(?i)(?:postgres(?:ql)?|mysql|mongodb(?:\\\\+srv)?|redis(?:s)?|valkey(?:s)?|https?)://[^:\\\\s]+:[^@\\\\s]+@")
	bearerRe   = regexp.MustCompile("(?i)(?:Bearer|Basic)\\\\s+[A-Za-z0-9._~+/=-]+")
	jwtRe      = regexp.MustCompile("eyJ[A-Za-z0-9_-]{8,}\\\\.[A-Za-z0-9_-]{8,}\\\\.[A-Za-z0-9_-]{8,}")
	apiKeyRe   = regexp.MustCompile("(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|(?:whsec|rk_live|sk_live)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)")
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
};
