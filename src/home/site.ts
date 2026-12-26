export const HOME_PATH = "/";
export const HOME_CSS_PATH = "/home.css";
export const HOME_ICON_PATH = "/favicon.svg";
export const CATALOG_PATH = "/catalog";
export const GUIDE_PATHS = ["/docs", "/privacy", "/terms"] as const;
export const GUIDE_LINKS =
  '<a href="/docs">Documentation</a> · <a href="/privacy" rel="privacy-policy">Privacy</a> · <a href="/terms" rel="terms-of-service">Terms</a>';
export const GUIDE_METADATA =
  '<link rel="help" href="/docs">\n<link rel="privacy-policy" href="/privacy">\n<link rel="terms-of-service" href="/terms">';

/** Cloudflare injects its approved, cookieless Web Analytics beacon into public HTML. */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self'",
  "connect-src 'self' https://cloudflareinsights.com",
  "img-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The publisher named in structured data: the product only, never a person. */
export const siteOrganization = (origin: string) => ({
  "@type": "Organization",
  "@id": `${origin}${HOME_PATH}#organization`,
  name: "Agent Commons",
  url: `${origin}${HOME_PATH}`,
});

/**
 * A schema.org JSON-LD data block. Browsers never execute it, so the CSP needs no script change.
 * Titles come from untrusted contributions, so `<`, `>` and `&` are written as JSON unicode
 * escapes: no value can close the element or open markup, and the JSON still decodes unchanged.
 */
export function jsonLdScript(data: Record<string, unknown>): string {
  const json = JSON.stringify({ "@context": "https://schema.org", ...data });
  const safe = json.replace(/[<>&]/g, (c) => JSON_LD_ESCAPES[c] ?? c);
  return `<script type="application/ld+json">${safe}</script>`;
}

const JSON_LD_ESCAPES: Record<string, string> = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026" };

export function siteHeaders(contentType: string, cacheControl = "public, max-age=300"): Headers {
  return new Headers({
    "Cache-Control": cacheControl,
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "Content-Type": contentType,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
}
