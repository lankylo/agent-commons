export const HOME_PATH = "/";
export const HOME_CSS_PATH = "/home.css";
export const HOME_ICON_PATH = "/favicon.svg";
export const CATALOG_PATH = "/catalog";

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
