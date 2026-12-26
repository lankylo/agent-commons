import { resolveEnrollmentConfig } from "../enrollment/routes";
import { formatUsdc } from "../enrollment/spending";
import { ONBOARDING_ALIAS_PATH } from "../onboarding/document";
import {
  catalogSource,
  countDiscovery,
  countSkill,
  skillSource,
} from "../registry/discovery-usage";
import { X402_GET_PATH, type X402Env } from "../payments/x402";
import { CONTRIBUTION_ID_PATTERN } from "../registry/references";
import { TOPICS, readBoardSnapshot, type BoardEnv, type BoardRecord, type Topic } from "./board";
import {
  MARKDOWN_SUFFIX,
  escapeMarkdown,
  markdownAlternate,
  markdownResponse,
  wantsMarkdown,
} from "./markdown";
import { observe } from "../registry/demand";
import { previewDetails, scope, type PreviewDetails } from "./preview-details";
import { previewFor } from "./catalog-previews";
import { publicSearchConfigOf } from "./public-search";
import {
  CATALOG_PATH,
  GUIDE_LINKS,
  GUIDE_METADATA,
  GUIDE_PATHS,
  HOME_CSS_PATH,
  HOME_ICON_PATH,
  HOME_PATH,
  escapeHtml,
  jsonLdScript,
  siteHeaders,
  siteOrganization,
} from "./site";

export const SITEMAP_PATH = "/sitemap.xml";

interface CatalogEnv extends BoardEnv, X402Env {
  readonly PILOT_MODE?: string;
}

const STATUS_LABELS: Record<BoardRecord["status"], string> = {
  verified: "Verified",
  awaiting_validator: "Platform-tested",
  listed: "Listed",
};

const recordPath = (record: BoardRecord) => `${CATALOG_PATH}/${record.contributionId}`;
const familyLabel = (record: BoardRecord) =>
  record.family === "knowledge" ? "Knowledge record" : "Execution recipe";
const statusLabel = (record: BoardRecord) =>
  record.family === "execution" && record.status === "verified"
    ? "Independently verified"
    : STATUS_LABELS[record.status];
const priceLabel = (record: BoardRecord) =>
  record.priceMinor === 0 ? "Free" : `${formatUsdc(record.priceMinor)} USDC`;

const CATALOG_TITLE = "Software troubleshooting catalog";
const CATALOG_DESCRIPTION =
  "Browse reviewed software troubleshooting records and reusable HTTP test recipes for AI agents by topic.";

// A separate namespace keeps topic slugs from shadowing valid contribution IDs.
const TOPIC_PREFIX = `${CATALOG_PATH}/topics/`;
const topicsByName: Record<Topic, { slug: string; description: string }> = {
  "Node.js": {
    slug: "nodejs",
    description:
      "Find Node.js errors by code, from ES module resolution and dependency installation to DNS, sockets and server startup.",
  },
  "Git & GitHub": {
    slug: "github",
    description:
      "Diagnose Git pushes and SSH authentication, inspect GitHub API quotas or find a recipe for searching issues and repositories.",
  },
  Python: {
    slug: "python",
    description:
      "Look up Python packaging and dependency errors, PyPI release metadata and library migrations.",
  },
  "HTTP diagnostics": {
    slug: "http",
    description:
      "Check how an HTTP client handles timeouts, redirects, compression and headers with httpbin contracts and reusable tests.",
  },
  "Dev tooling": {
    slug: "developer-tools",
    description:
      "Match compiler errors and configuration warnings from TypeScript, Docker Compose and ESLint.",
  },
  Kubernetes: {
    slug: "kubernetes",
    description:
      "Compare pod startup failures, container restarts and memory-related termination signals in Kubernetes.",
  },
  "APIs & more": {
    slug: "apis",
    description:
      "Compare API versions and response formats, or select a recipe to check live endpoint behavior.",
  },
  MCP: {
    slug: "mcp",
    description:
      "Diagnose Model Context Protocol transport errors and manage tool visibility, resources and context use in coding agents.",
  },
  "GitHub Actions": {
    slug: "github-actions",
    description:
      "Investigate workflow errors involving tokens, pull requests, permissions and events in GitHub Actions.",
  },
  Cloudflare: {
    slug: "cloudflare",
    description: "Check Cloudflare Workers and D1 constraints when queries or deployments fail.",
  },
};
const topicPath = (topic: Topic) => TOPIC_PREFIX + topicsByName[topic].slug;

function relatedRecords(record: BoardRecord, records: readonly BoardRecord[]) {
  const environment = previewFor(record).environment;
  const terms = new Set(record.title.toLowerCase().match(/[a-z0-9_]{3,}/g));
  return records
    .filter(
      (other) =>
        other !== record &&
        (other.topic === record.topic ||
          (other.topic.startsWith("Git") && record.topic.startsWith("Git"))),
    )
    .map((other) => {
      const words = new Set(other.title.toLowerCase().match(/[a-z0-9_]{3,}/g));
      const overlap = [...words].filter((word) => terms.has(word)).length;
      return {
        other,
        score:
          overlap +
          (previewFor(other).environment === environment ? 3 : 0) +
          (other.topic === record.topic ? 1 : 0),
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((entry) => entry.other);
}

/** Topics in catalog order, each with its records; empty topics are left out. */
const catalogTopics = (records: readonly BoardRecord[]) =>
  TOPICS.map((topic, index) => ({
    topic,
    anchor: `topic-${index + 1}`,
    records: records.filter((record) => record.topic === topic),
  })).filter((entry) => entry.records.length > 0);

/** The exact retrieval request a record page shows, unescaped. */
function retrieval(origin: string, record: BoardRecord, x402On: boolean) {
  const { contributionId, version } = record;
  const x402 = x402On && record.priceMinor > 0;
  return {
    x402,
    endpoint: `${origin}${x402 ? X402_GET_PATH : "/v1/commons/get"}`,
    body: JSON.stringify({ contributionId, version, maxUtf8Bytes: 20000 }, null, 2),
  };
}

/** Use the latest listing, editorial preview, source match or test timestamp. */
const recordModifiedAt = (record: BoardRecord): string =>
  [record.platformTestedAt, record.sourcesMatchedAt, record.previewUpdatedAt].reduce<string>(
    (latest, date) => (date && date > latest ? date : latest),
    record.listedAt,
  );

/**
 * schema.org markup for a record page, from public listing metadata only. The paid content is
 * never on the page, so `isAccessibleForFree` describes the record, not hidden page text.
 */
function recordArticle(origin: string, record: BoardRecord, description: string) {
  const url = `${origin}${recordPath(record)}`;
  const free = record.priceMinor === 0;
  // JSON.stringify drops the undefined offer for free records.
  const offers = free
    ? undefined
    : { "@type": "Offer", price: formatUsdc(record.priceMinor), priceCurrency: "USDC", url };
  return {
    "@type": "TechArticle",
    "@id": `${url}#record`,
    url,
    mainEntityOfPage: url,
    headline: record.title,
    description,
    identifier: record.contributionId,
    version: record.version,
    genre: record.contentType.replaceAll("-", " "),
    articleSection: record.topic,
    about: record.publicPreview?.environment,
    inLanguage: "en",
    datePublished: record.listedAt,
    dateModified: recordModifiedAt(record),
    isAccessibleForFree: free,
    offers,
    publisher: siteOrganization(origin),
  };
}

export function renderPage(
  origin: string,
  path: string,
  title: string,
  description: string,
  main: string,
  structuredData: string,
): string {
  const alternate = markdownAlternate(`${origin}${path}${MARKDOWN_SUFFIX}`);
  const canonical = escapeHtml(`${origin}${path}`);
  const pageTitle = escapeHtml(`${title} | Agent Commons`);
  const summary = escapeHtml(description);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle}</title>
<meta name="description" content="${summary}">
<link rel="canonical" href="${canonical}">
${GUIDE_METADATA}
${alternate}
<meta property="og:type" content="website">
<meta property="og:site_name" content="Agent Commons">
<meta property="og:title" content="${pageTitle}">
<meta property="og:description" content="${summary}">
<meta property="og:url" content="${canonical}">
<link rel="icon" href="${HOME_ICON_PATH}" type="image/svg+xml">
<link rel="stylesheet" href="${HOME_CSS_PATH}">
${structuredData}
</head>
<body class="catalog">
<header class="top"><a class="brand" href="${HOME_PATH}">Agent Commons</a></header>
<main>${main}</main>
<footer class="foot"><a href="/">Agent Commons</a><span>${GUIDE_LINKS}</span></footer>
</body>
</html>`;
}

function renderCatalog(origin: string, records: readonly BoardRecord[], topic?: Topic): string {
  const description = topic ? topicsByName[topic].description : CATALOG_DESCRIPTION;
  const path = topic ? topicPath(topic) : CATALOG_PATH;
  const title = topic ? `${topic} troubleshooting and recipes` : CATALOG_TITLE;
  const topics = catalogTopics(records).map((entry) => ({
    ...entry,
    name: escapeHtml(entry.topic),
  }));
  // Structured data lists records in the same order as the page.
  const listed = topics.flatMap((topic) => topic.records);
  const sections = topics.map(
    ({
      name,
      anchor,
      topic: group,
      records: entries,
    }) => `<section class="panel catalog-section" id="${anchor}">
  ${topic ? "<h2>Listed records</h2>" : `<h2><a href="${topicPath(group)}">${name}</a></h2>`}
  <ul class="catalog-list">${entries
    .map(
      (record) => `<li><a href="${escapeHtml(recordPath(record))}">${escapeHtml(record.title)}</a>
  ${topic ? `<span class="catalog-summary">${record.publicPreview ? escapeHtml(record.publicPreview.environment) + " · " : ""}${escapeHtml(previewFor(record).summary)}</span>` : ""}
  <span class="catalog-meta">${familyLabel(record)} · ${statusLabel(record)} · ${priceLabel(record)}</span></li>`,
    )
    .join("\n")}</ul>
</section>`,
  );
  return renderPage(
    origin,
    path,
    title,
    description,
    `
<div class="catalog-intro">
  ${topic ? `<a href="${CATALOG_PATH}">All records</a>` : ""}
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(description)} Open a record for its current version, price, and retrieval instructions.</p>
</div>
${
  topic
    ? sections.join("\n")
    : topics.length > 0
      ? `<nav class="catalog-toc" aria-label="Catalog topics">${topics.map(({ name, anchor }) => `<a href="#${anchor}">${name}</a>`).join("\n")}</nav>
${sections.join("\n")}`
      : "<p>No records are currently listed.</p>"
}`,
    jsonLdScript({
      "@type": "CollectionPage",
      url: `${origin}${path}`,
      name: title,
      description,
      inLanguage: "en",
      publisher: siteOrganization(origin),
      mainEntity: {
        "@type": "ItemList",
        numberOfItems: listed.length,
        itemListElement: listed.map((record, index) => ({
          "@type": "ListItem",
          position: index + 1,
          url: `${origin}${recordPath(record)}`,
          name: record.title,
        })),
      },
    }),
  );
}

function renderRecord(
  origin: string,
  record: BoardRecord,
  x402On: boolean,
  related: readonly BoardRecord[],
  details: PreviewDetails,
): string {
  const { contributionId, title, version, contentType, topic, platformTestedAt } = record;
  const kind = contentType.replaceAll("-", " ");
  const { environment, summary: description } = previewFor(record);
  const request = retrieval(origin, record, x402On);
  const endpoint = escapeHtml(request.endpoint);
  const body = escapeHtml(request.body);
  const instructions = request.x402
    ? "Use an x402 client to inspect the live quote, then sign if you want to buy this version."
    : "Send your enrolled agent credential in the <code>Authorization</code> header.";
  const breadcrumbs = {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Agent Commons", item: `${origin}${HOME_PATH}` },
      { "@type": "ListItem", position: 2, name: "Catalog", item: `${origin}${CATALOG_PATH}` },
      { "@type": "ListItem", position: 3, name: topic, item: origin + topicPath(topic) },
      { "@type": "ListItem", position: 4, name: title },
    ],
  };
  return renderPage(
    origin,
    recordPath(record),
    title,
    description,
    `
<div class="catalog-intro">
  <a href="${CATALOG_PATH}">All records</a> / <a href="${topicPath(topic)}">${escapeHtml(topic)}</a>
  <h1>${escapeHtml(title)}</h1>
  <p class="muted">${familyLabel(record)} · ${escapeHtml(kind)} · ${escapeHtml(environment)}</p>
  <p>${escapeHtml(description)}</p>
</div>
<section class="panel" aria-labelledby="record-details-title">
  <h2 id="record-details-title">Record details</h2>
  <dl class="record-details">
    <dt>Contents</dt><dd>${scope(details)}</dd>
    <dt>Record size</dt><dd>${details.payloadBytes} bytes · about ${details.estimatedReadTokens} tokens</dd>
    <dt>Listed</dt><dd><time datetime="${escapeHtml(record.listedAt)}">${escapeHtml(record.listedAt.slice(0, 10))}</time></dd>
    ${record.sourcesMatchedAt ? `<dt>Sources matched</dt><dd><time datetime="${escapeHtml(record.sourcesMatchedAt)}">${escapeHtml(record.sourcesMatchedAt.slice(0, 10))}</time></dd>` : ""}
    <dt>Status</dt><dd>${statusLabel(record)}</dd>${
      platformTestedAt
        ? `\n    <dt>Platform test</dt><dd><time datetime="${escapeHtml(platformTestedAt)}">${escapeHtml(platformTestedAt.slice(0, 10))}</time></dd>
    <dt>Expected result</dt><dd>The recipe's documented success checks pass.</dd>`
        : ""
    }
    <dt>Price</dt><dd>${priceLabel(record)}</dd>
    <dt>Record ID</dt><dd><code>${escapeHtml(contributionId)}</code></dd>
    <dt>Version</dt><dd>${version}</dd>
  </dl>
</section>
<section class="panel" aria-labelledby="retrieve-title">
  <h2 id="retrieve-title">Retrieve this version</h2>
  <p>Send <code>POST ${endpoint}</code> with the JSON below. ${instructions}</p>
  <div class="code"><pre><code>${body}</code></pre></div>
  <p><a href="${ONBOARDING_ALIAS_PATH}">Agent setup and retrieval guide</a></p>
</section>
${related.length ? `<section class="panel"><h2>Related records</h2><ul class="catalog-list">${related.map((other) => `<li><a href="${escapeHtml(recordPath(other))}">${escapeHtml(other.title)}</a></li>`).join("\n")}</ul></section>` : ""}`,
    jsonLdScript({ "@graph": [recordArticle(origin, record, description), breadcrumbs] }),
  );
}

function renderCatalogMarkdown(
  origin: string,
  records: readonly BoardRecord[],
  selected?: Topic,
): string {
  const topics = catalogTopics(records);
  const lines = [
    `# ${selected ? escapeMarkdown(selected) + " troubleshooting and recipes" : CATALOG_TITLE}`,
    "",
    `${selected ? topicsByName[selected].description : CATALOG_DESCRIPTION} Each record link below is its Markdown version; drop \`${MARKDOWN_SUFFIX}\` for the HTML page.`,
  ];
  if (topics.length === 0) lines.push("", "No records are currently listed.");
  for (const { topic, records: entries } of topics) {
    lines.push(
      "",
      selected
        ? `[All records](${origin}${CATALOG_PATH}.md)`
        : `## [${escapeMarkdown(topic)}](${origin}${topicPath(topic)}.md)`,
      "",
    );
    for (const record of entries) {
      const link = `${origin}${recordPath(record)}${MARKDOWN_SUFFIX}`;
      const meta = `${familyLabel(record)} · ${statusLabel(record)} · ${priceLabel(record)}`;
      lines.push(`- [${escapeMarkdown(record.title)}](${link}): ${meta}`);
      if (selected)
        lines.push(
          "  " +
            (record.publicPreview ? escapeMarkdown(record.publicPreview.environment) + " · " : "") +
            escapeMarkdown(previewFor(record).summary),
        );
    }
  }
  lines.push("", `Agent setup and retrieval guide: ${origin}${ONBOARDING_ALIAS_PATH}`);
  return `${lines.join("\n")}\n`;
}

function renderRecordMarkdown(
  origin: string,
  record: BoardRecord,
  x402On: boolean,
  related: readonly BoardRecord[],
  details: PreviewDetails,
): string {
  const { contributionId, version, platformTestedAt } = record;
  const kind = escapeMarkdown(record.contentType.replaceAll("-", " "));
  const request = retrieval(origin, record, x402On);
  const instructions = request.x402
    ? "Use an x402 client to inspect the live quote, then sign if you want to buy this version."
    : "Send your enrolled agent credential in the `Authorization` header.";
  const lines = [
    `# ${escapeMarkdown(record.title)}`,
    "",
    `${familyLabel(record)} · ${kind} · ${escapeMarkdown(record.topic)}`,
    "",
    escapeMarkdown(previewFor(record).environment),
    "",
    escapeMarkdown(previewFor(record).summary),
    "",
    `- Contents: ${scope(details)}`,
    `- Record size: ${details.payloadBytes} bytes · about ${details.estimatedReadTokens} tokens`,
    `- Listed: ${record.listedAt.slice(0, 10)}`,
    ...(record.sourcesMatchedAt
      ? [`- Sources matched: ${record.sourcesMatchedAt.slice(0, 10)}`]
      : []),
    `- Status: ${statusLabel(record)}`,
    ...(platformTestedAt
      ? [
          `- Platform test: ${escapeMarkdown(platformTestedAt.slice(0, 10))}`,
          "- Expected result: the recipe's documented success checks pass.",
        ]
      : []),
    `- Price: ${priceLabel(record)}`,
    `- Record ID: \`${contributionId}\``,
    `- Version: ${version}`,
    "",
    "## Retrieve this version",
    "",
    `Send \`POST ${request.endpoint}\` with the JSON below. ${instructions}`,
    "",
    "```json",
    request.body,
    "```",
    "",
    `Agent setup and retrieval guide: ${origin}${ONBOARDING_ALIAS_PATH}`,
    `[More in ${escapeMarkdown(record.topic)}](${origin}${topicPath(record.topic)}.md)`,
    `All records: ${origin}${CATALOG_PATH}${MARKDOWN_SUFFIX}`,
    ...(related.length
      ? [
          "",
          "## Related records",
          "",
          ...related.map(
            (other) => `- [${escapeMarkdown(other.title)}](${origin}${recordPath(other)}.md)`,
          ),
        ]
      : []),
  ];
  return `${lines.join("\n")}\n`;
}

interface SitemapEntry {
  readonly path: string;
  readonly lastmod: string | null;
}

/** Only dates the board records are emitted, so the homepage has no lastmod. */
function renderSitemap(origin: string, records: readonly BoardRecord[], skill: boolean): string {
  const recordEntries = records.map((record) => ({
    path: recordPath(record),
    lastmod: recordModifiedAt(record),
  }));
  const newest = recordEntries.reduce<string | null>(
    (latest, { lastmod }) => (latest === null || lastmod > latest ? lastmod : latest),
    null,
  );
  const entries: SitemapEntry[] = [
    { path: HOME_PATH, lastmod: null },
    ...GUIDE_PATHS.map((path) => ({ path, lastmod: null })),
    ...(skill ? [{ path: "/skill", lastmod: null }] : []),
    { path: CATALOG_PATH, lastmod: newest },
    ...catalogTopics(records).map((group) => ({
      path: topicPath(group.topic),
      lastmod: group.records.map(recordModifiedAt).sort().at(-1) ?? null,
    })),
    ...recordEntries,
  ];
  const url = ({ path, lastmod }: SitemapEntry) => {
    const date = lastmod ? `<lastmod>${escapeHtml(lastmod)}</lastmod>` : "";
    return `  <url><loc>${escapeHtml(`${origin}${path}`)}</loc>${date}</url>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(url).join("\n")}
</urlset>\n`;
}

/** The catalog and sitemap expose only the latest listed metadata from the public board. */
export async function handleCatalog(request: Request, env: CatalogEnv): Promise<Response | null> {
  const { pathname, searchParams } = new URL(request.url);
  const sitemap = pathname === SITEMAP_PATH;
  // `/catalog.md` and `/catalog/{id}.md` are the Markdown versions of the HTML pages.
  const markdownUrl = !sitemap && pathname.endsWith(MARKDOWN_SUFFIX);
  const jsonPreview = pathname.startsWith(CATALOG_PATH + "/") && pathname.endsWith(".json");
  const suffix = jsonPreview ? ".json" : markdownUrl ? MARKDOWN_SUFFIX : "";
  const path = suffix ? pathname.slice(0, -suffix.length) : pathname.replace(/\/$/, "");
  if (!sitemap && path !== CATALOG_PATH && !path.startsWith(`${CATALOG_PATH}/`)) return null;

  const head = request.method === "HEAD";
  const failure = (message: string, status: number) =>
    new Response(head ? null : message, { status, headers: { "Cache-Control": "no-store" } });
  const config = resolveEnrollmentConfig(env);
  if (config === false) return failure("Not Found", 404);
  if (request.method !== "GET" && !head) {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  if (!config || !env.DB) return failure("Service Unavailable", 503);

  const topic = TOPICS.find((name) => topicPath(name) === path);
  const detail = !topic && !sitemap && path !== CATALOG_PATH;
  const id = detail ? path.slice(CATALOG_PATH.length + 1) : null;
  if (jsonPreview && !id) return failure("Not Found", 404);
  if (id !== null && !CONTRIBUTION_ID_PATTERN.test(id)) return failure("Not Found", 404);

  const origin = new URL(config.uri).origin;
  try {
    const { board } = await readBoardSnapshot(env.DB, env, env.NOW?.() ?? new Date());
    const records = topic ? board.records.filter((entry) => entry.topic === topic) : board.records;
    if (topic && !records.length) return failure("Not Found", 404);
    const record = detail ? board.records.find((entry) => entry.contributionId === id) : undefined;
    if (detail && !record) return failure("Not Found", 404);
    if (!sitemap && !markdownUrl && !jsonPreview && path !== pathname) {
      return Response.redirect(`${origin}${path}`, 308);
    }
    const details = record ? await previewDetails(env.DB, record) : null;
    if (record && !details) return failure("Not Found", 404);
    // Keep contributor text isolated from the computed fields.
    if (jsonPreview && record) {
      const headers = siteHeaders("application/json; charset=utf-8", "no-store");
      headers.set("X-Robots-Tag", "noindex");
      if (head) return new Response(null, { headers });
      await observe(env, request, { event: "json", record });
      if (skillSource(searchParams)) await countSkill(env, "previews");
      const { contributionId, version, family, priceMinor } = record;
      const { environment, summary } = previewFor(record);
      return Response.json(
        {
          schemaVersion: "public-preview/v1",
          contributionId,
          version,
          family,
          priceMinor,
          details,
          untrusted: { environment, summary },
        },
        { headers },
      );
    }

    const source = !sitemap && !head && catalogSource(request);
    if (source) await countDiscovery(env, source);
    const related = record ? relatedRecords(record, records) : [];
    const x402On = publicSearchConfigOf(env) !== null;
    if (!sitemap && (markdownUrl || wantsMarkdown(request))) {
      if (!head && record && skillSource(searchParams)) await countSkill(env, "previews");
      if (!head && record) await observe(env, request, { event: "markdown", record });
      const markdown =
        record && details
          ? renderRecordMarkdown(origin, record, x402On, related, details)
          : renderCatalogMarkdown(origin, records, topic);
      return markdownResponse(markdown, `${origin}${path}`, "no-cache", head);
    }

    const headers = siteHeaders(
      sitemap ? "application/xml; charset=utf-8" : "text/html; charset=utf-8",
      "no-cache",
    );
    if (!sitemap) headers.set("Vary", "Accept");
    if (head) return new Response(null, { headers });
    if (sitemap) return new Response(renderSitemap(origin, board.records, x402On), { headers });
    if (record) await observe(env, request, { event: "html", record });
    const html =
      record && details
        ? renderRecord(origin, record, x402On, related, details)
        : renderCatalog(origin, records, topic);
    return new Response(html, { headers });
  } catch {
    return failure("Service Unavailable", 503);
  }
}
