---
name: security-and-motion-glossary
version: 1.0.0
memory_tier: L3-domain-on-demand
role: Concise operational glossary of high-confusion security and motion/UI terms (0 tokens on cold-start)
---

# Security & Motion/UI Operational Glossary (`docs/wiki/glossary/security-and-motion.md`)

> **Usage:** Load on demand only when implementing security controls or `SLOT_CRAFT` micro-interactions. Max 2 lines per term (operational meaning + verifiable code criterion).

| Term | Operational Meaning | Verifiable Criterion in Code |
| :--- | :--- | :--- |
| **XSS vs. CSP** | XSS injects executable script into DOM; CSP restricts allowed script/resource origins as defense in depth. | Zero unsanitized `{@html}` + `Content-Security-Policy` header without `unsafe-inline` in production. |
| **CSRF vs. CORS** | CORS controls which origins may *read* responses; CSRF prevents foreign sites from *executing* cookie-backed mutations. | `Origin` check + `SameSite=Lax\|Strict` cookies (CSRF); explicit allowlist without `*` + credentials (CORS). |
| **Real MIME (*magic bytes*)** | Verify file type from initial binary signature on the server, never trusting filename extension or `Content-Type`. | Binary magic-byte check + byte-size cap + UUID rename + storage outside webroot. |
| **Atomic RBAC** | Authorize by granular permission code (`<module>:<action>`), never by hardcoded role name strings. | `requirePermission(actor, code)` in `application/`; zero `roles.includes("admin")` outside `core/domain/rbac.ts`. |
| **GPU Compositing (60/120fps)** | Animate only compositor-thread properties to avoid layout thrashing and repaints. | Animate only `transform` and `opacity`; never animate `top`, `left`, `width`, `height`, or `margin`. |
| **Interruptible Animations** | Motion that smoothly reverses or redirects mid-flight when user input changes state. | State-driven CSS/WAAPI transitions; zero input-blocking timers or `pointer-events: none` locks. |
| **Skeleton Transition (`CLS = 0`)** | Placeholder reserving exact final geometry that crossfades into real content without jump. | `CLS <= 0.05` in `SA2_DESIGN`; respects `prefers-reduced-motion: reduce`. |
| **Hold to Confirm** | Destructive-action control requiring sustained press with visible progress that cancels on early release. | Cancelable progress indicator + accessible keyboard/modal confirmation equivalent. |
| **Real-Time Input Feedback** | Progressive requirement/validity indicators while typing instead of waiting for submit failure. | Inline hints bound with `aria-describedby` + `aria-live="polite"`; always re-validated server-side with Zod. |
