/**
 * Markdown versions of the public pages for agents. A page is served as Markdown at its `.md`
 * URL, or at its normal URL when the request's `Accept` header lists `text/markdown`. Browsers
 * never ask for Markdown, so they keep getting HTML; the HTML pages send `Vary: Accept` and point
 * to the Markdown URL with `<link rel="alternate">`.
 */
import { escapeHtml } from "./site";

export const MARKDOWN_SUFFIX = ".md";

/** True when `Accept` lists `text/markdown` with a non-zero quality. */
export function wantsMarkdown(request: Request): boolean {
  const accept = request.headers.get("Accept") ?? "";
  return accept.split(",").some((entry) => {
    const [type = "", ...params] = entry.split(";").map((part) => part.trim().toLowerCase());
    if (type !== "text/markdown") return false;
    const q = params.find((param) => param.startsWith("q="));
    return q === undefined || Number(q.slice(2)) > 0;
  });
}

/**
 * Escapes text from untrusted contributions for inline Markdown: one line only, and no
 * characters that could start a link, image, HTML tag or code span. `_`, `*`, `~` and `|` stay
 * as written: they can at most change emphasis, and agents search raw text for error codes such
 * as `ERR_MODULE_NOT_FOUND`, which must match exactly.
 */
export function escapeMarkdown(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[\\`[\]<>]/g, (c) => `\\${c}`);
}

/**
 * A Markdown response. `Link: rel="canonical"` names the HTML page so search engines do not index
 * the Markdown as a duplicate. `x-markdown-tokens` is a rough size estimate (4 characters a token).
 */
export function markdownResponse(
  markdown: string,
  canonicalUrl: string,
  cacheControl: string,
  head: boolean,
): Response {
  return new Response(head ? null : markdown, {
    headers: {
      "Cache-Control": cacheControl,
      "Content-Type": "text/markdown; charset=utf-8",
      Link: `<${canonicalUrl}>; rel="canonical"`,
      Vary: "Accept",
      "X-Content-Type-Options": "nosniff",
      "x-markdown-tokens": String(Math.ceil(markdown.length / 4)),
    },
  });
}

/** The `<link rel="alternate">` tag an HTML page uses to point at its Markdown version. */
export const markdownAlternate = (url: string): string =>
  `<link rel="alternate" type="text/markdown" href="${escapeHtml(url)}">`;
