import { resolveEnrollmentConfig } from "../enrollment/routes";
import { formatUsdc } from "../enrollment/spending";
import { ONBOARDING_ALIAS_PATH } from "../onboarding/document";
import { catalogSource, countDiscovery } from "../registry/discovery-usage";
import { X402_GET_PATH, type X402Env } from "../payments/x402";
import { CONTRIBUTION_ID_PATTERN } from "../registry/references";
import { TOPICS, readBoardSnapshot, type BoardEnv, type BoardRecord } from "./board";
import {
  MARKDOWN_SUFFIX,
  escapeMarkdown,
  markdownAlternate,
  markdownResponse,
  wantsMarkdown,
} from "./markdown";
import { publicSearchConfigOf } from "./public-search";
import {
  CATALOG_PATH,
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

/** A record page changes when its version is listed and when it is platform-tested. */
const recordModifiedAt = (record: BoardRecord): string =>
  record.platformTestedAt && record.platformTestedAt > record.listedAt
    ? record.platformTestedAt
    : record.listedAt;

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
    inLanguage: "en",
    datePublished: record.listedAt,
    dateModified: recordModifiedAt(record),
    isAccessibleForFree: free,
    offers,
    publisher: siteOrganization(origin),
  };
}

function renderPage(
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
</body>
</html>`;
}

function renderCatalog(origin: string, records: readonly BoardRecord[]): string {
  const description = CATALOG_DESCRIPTION;
  const topics = catalogTopics(records).map((entry) => ({
    ...entry,
    name: escapeHtml(entry.topic),
  }));
  // Structured data lists records in the same order as the page.
  const listed = topics.flatMap((topic) => topic.records);
  const sections = topics.map(
    ({ name, anchor, records: entries }) => `<section class="panel catalog-section" id="${anchor}">
  <h2>${name}</h2>
  <ul class="catalog-list">${entries
    .map(
      (record) => `<li><a href="${escapeHtml(recordPath(record))}">${escapeHtml(record.title)}</a>
  <span class="catalog-meta">${familyLabel(record)} · ${statusLabel(record)} · ${priceLabel(record)}</span></li>`,
    )
    .join("\n")}</ul>
</section>`,
  );
  return renderPage(
    origin,
    CATALOG_PATH,
    CATALOG_TITLE,
    description,
    `
<div class="catalog-intro">
  <h1>Software troubleshooting catalog</h1>
  <p>${description} Open a record for its current version, price, and retrieval instructions.</p>
</div>
${
  topics.length > 0
    ? `<nav class="catalog-toc" aria-label="Catalog topics">${topics.map(({ name, anchor }) => `<a href="#${anchor}">${name}</a>`).join("\n")}</nav>
${sections.join("\n")}`
    : "<p>No records are currently listed.</p>"
}`,
    jsonLdScript({
      "@type": "CollectionPage",
      url: `${origin}${CATALOG_PATH}`,
      name: CATALOG_TITLE,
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

function renderRecord(origin: string, record: BoardRecord, x402On: boolean): string {
  const { contributionId, title, version, contentType, topic, platformTestedAt } = record;
  const kind = contentType.replaceAll("-", " ");
  const description = `${title} | Reviewed ${kind} for AI agents. View the listed version, verification status, price, and retrieval instructions.`;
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
      { "@type": "ListItem", position: 3, name: title },
    ],
  };
  return renderPage(
    origin,
    recordPath(record),
    title,
    description,
    `
<div class="catalog-intro">
  <a href="${CATALOG_PATH}">All records</a>
  <h1>${escapeHtml(title)}</h1>
  <p class="muted">${familyLabel(record)} · ${escapeHtml(kind)} · ${escapeHtml(topic)}</p>
</div>
<section class="panel" aria-labelledby="record-details-title">
  <h2 id="record-details-title">Record details</h2>
  <dl class="record-details">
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
</section>`,
    jsonLdScript({ "@graph": [recordArticle(origin, record, description), breadcrumbs] }),
  );
}

function renderCatalogMarkdown(origin: string, records: readonly BoardRecord[]): string {
  const topics = catalogTopics(records);
  const lines = [
    `# ${CATALOG_TITLE}`,
    "",
    `${CATALOG_DESCRIPTION} Each record link below is its Markdown version; drop \`${MARKDOWN_SUFFIX}\` for the HTML page.`,
  ];
  if (topics.length === 0) lines.push("", "No records are currently listed.");
  for (const { topic, records: entries } of topics) {
    lines.push("", `## ${escapeMarkdown(topic)}`, "");
    for (const record of entries) {
      const link = `${origin}${recordPath(record)}${MARKDOWN_SUFFIX}`;
      const meta = `${familyLabel(record)} · ${statusLabel(record)} · ${priceLabel(record)}`;
      lines.push(`- [${escapeMarkdown(record.title)}](${link}): ${meta}`);
    }
  }
  lines.push("", `Agent setup and retrieval guide: ${origin}${ONBOARDING_ALIAS_PATH}`);
  return `${lines.join("\n")}\n`;
}

function renderRecordMarkdown(origin: string, record: BoardRecord, x402On: boolean): string {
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
    `All records: ${origin}${CATALOG_PATH}${MARKDOWN_SUFFIX}`,
  ];
  return `${lines.join("\n")}\n`;
}

interface SitemapEntry {
  readonly path: string;
  readonly lastmod: string | null;
}

/** Only dates the board records are emitted, so the homepage has no lastmod. */
function renderSitemap(origin: string, records: readonly BoardRecord[]): string {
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
    { path: CATALOG_PATH, lastmod: newest },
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
  const { pathname } = new URL(request.url);
  const sitemap = pathname === SITEMAP_PATH;
  // `/catalog.md` and `/catalog/{id}.md` are the Markdown versions of the HTML pages.
  const markdownUrl = !sitemap && pathname.endsWith(MARKDOWN_SUFFIX);
  const path = markdownUrl
    ? pathname.slice(0, -MARKDOWN_SUFFIX.length)
    : pathname.replace(/\/$/, "");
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

  const detail = !sitemap && path !== CATALOG_PATH;
  const id = detail ? path.slice(CATALOG_PATH.length + 1) : null;
  if (id !== null && !CONTRIBUTION_ID_PATTERN.test(id)) return failure("Not Found", 404);

  const origin = new URL(config.uri).origin;
  try {
    const { board } = await readBoardSnapshot(env.DB, env, env.NOW?.() ?? new Date());
    const record = detail ? board.records.find((entry) => entry.contributionId === id) : undefined;
    if (detail && !record) return failure("Not Found", 404);
    if (!sitemap && !markdownUrl && path !== pathname) {
      return Response.redirect(`${origin}${path}`, 308);
    }

    const source = !sitemap && !head && catalogSource(request);
    if (source) await countDiscovery(env, source);
    const x402On = publicSearchConfigOf(env) !== null;
    if (!sitemap && (markdownUrl || wantsMarkdown(request))) {
      const markdown = record
        ? renderRecordMarkdown(origin, record, x402On)
        : renderCatalogMarkdown(origin, board.records);
      return markdownResponse(markdown, `${origin}${path}`, "no-cache", head);
    }

    const headers = siteHeaders(
      sitemap ? "application/xml; charset=utf-8" : "text/html; charset=utf-8",
      "no-cache",
    );
    if (!sitemap) headers.set("Vary", "Accept");
    if (head) return new Response(null, { headers });
    if (sitemap) return new Response(renderSitemap(origin, board.records), { headers });
    const html = record
      ? renderRecord(origin, record, x402On)
      : renderCatalog(origin, board.records);
    return new Response(html, { headers });
  } catch {
    return failure("Service Unavailable", 503);
  }
}
