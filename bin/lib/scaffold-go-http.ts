export const GATE_2B_GO_HTTP_FILES: Readonly<Record<string, string>> = {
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
	"net"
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

func clientIPKey(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err == nil && host != "" {
		return host
	}
	return remoteAddr
}

// MaxBodyBytes caps incoming request body size to prevent memory exhaustion DoS.
func MaxBodyBytes(maxBytes int64) func(http.Handler) http.Handler {
	if maxBytes <= 0 {
		maxBytes = 1 << 20
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
			next.ServeHTTP(w, r)
		})
	}
}

// RateLimit applies a bounded per-client fixed-window limiter for auth and AI endpoints.
func RateLimit(maxRequests int, window time.Duration) func(http.Handler) http.Handler {
	const maxBuckets = 10_000
	type bucket struct {
		count   int
		resetAt time.Time
	}
	var mu sync.Mutex
	buckets := make(map[string]bucket)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := clientIPKey(r.RemoteAddr)
			now := time.Now()
			mu.Lock()
			if _, exists := buckets[key]; !exists && len(buckets) >= maxBuckets {
				for k, v := range buckets {
					if now.After(v.resetAt) {
						delete(buckets, k)
					}
				}
				if len(buckets) >= maxBuckets {
					for k := range buckets {
						delete(buckets, k)
						break
					}
				}
			}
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
		addr = addr.Unmap()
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
	guarded := *client
	prevRedirect := guarded.CheckRedirect
	guarded.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if err := ValidateOutboundURL(next.URL.String(), false); err != nil {
			return err
		}
		if prevRedirect != nil {
			return prevRedirect(next, via)
		}
		if len(via) >= 5 {
			return errors.New("stopped after 5 redirects")
		}
		return nil
	}
	var lastErr error
	for attempt := 0; attempt <= maxRetries; attempt++ {
		cloned, cloneErr := cloneRetryRequest(ctx, req, attempt)
		if cloneErr != nil {
			return nil, cloneErr
		}
		resp, err := guarded.Do(cloned)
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
