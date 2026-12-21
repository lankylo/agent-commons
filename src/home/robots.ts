/**
 * `/robots.txt`: crawl rules and Content Signals for search engines and AI crawlers.
 *
 * Public pages allow indexing and live AI use, and decline training. Credential and payment routes are excluded because a crawler
 * can only receive errors from them; `/v1/public/` stays crawlable because the homepage loads its
 * live board from there. The `Sitemap` line uses the configured site origin and is left out when
 * that origin is unavailable. This file is always served, so a configuration problem never turns
 * into a 5xx that crawlers read as "disallow everything". Cloudflare's managed robots.txt, when
 * enabled on the zone, prepends its Content Signals preamble to this body.
 */
import { resolveEnrollmentConfig, type EnrollmentEnv } from "../enrollment/routes";
import { SITEMAP_PATH } from "./catalog";

export const ROBOTS_PATH = "/robots.txt";

export const CONTENT_SIGNAL = "search=yes, ai-input=yes, ai-train=no";

export function renderRobots(origin: string | null): string {
  const lines = [
    "User-agent: *",
    `Content-Signal: ${CONTENT_SIGNAL}`,
    "Allow: /",
    "Allow: /v1/public/",
    "Disallow: /v1/",
    "Disallow: /mcp",
  ];
  if (origin) lines.push("", `Sitemap: ${origin}${SITEMAP_PATH}`);
  return `${lines.join("\n")}\n`;
}

export function handleRobots(request: Request, env: EnrollmentEnv): Response | null {
  if (new URL(request.url).pathname !== ROBOTS_PATH) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const config = resolveEnrollmentConfig(env);
  const origin = config ? new URL(config.uri).origin : null;
  return new Response(request.method === "HEAD" ? null : renderRobots(origin), {
    headers: {
      "Cache-Control": "public, max-age=3600",
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
