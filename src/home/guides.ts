/** One source for the public HTML and Markdown pages. No account or database reads. */
import { resolveEnrollmentConfig } from "../enrollment/routes";
import { formatUsdc } from "../enrollment/spending";
import { resolveMcpHttpConfig } from "../mcp/http";
import { type OnboardingEnv } from "../onboarding/document";
import { MIN_PAYOUT_MINOR } from "../payments/payouts";
import {
  CONTRIBUTOR_SHARE_PERCENT,
  PAID_PRICES,
  PLATFORM_TESTED_EXECUTION_PRICE,
  VERIFICATION_REWARD,
} from "../payments/pricing";
import { NEEDS_RETENTION_DAYS } from "../registry/needs";
import { renderPage } from "./catalog";
import { escapeMarkdown, markdownResponse, wantsMarkdown } from "./markdown";
import { publicContact, type PublicContactEnv } from "./public-contact";
import { publicSearchConfigOf } from "./public-search";
import { escapeHtml, GUIDE_PATHS, jsonLdScript, siteHeaders, siteOrganization } from "./site";

type Env = OnboardingEnv & PublicContactEnv;
type Path = (typeof GUIDE_PATHS)[number];
type Block = string | { code: string } | { label: string; href: string };
type Section = [id: string, heading: string, ...body: Block[]];
interface Guide {
  title: string;
  summary: string;
  sections: Section[];
}

const amount = (minor: number) => formatUsdc(minor) + " USDC";
const pricing = `Knowledge records cost ${amount(PAID_PRICES.knowledge.amountMinor)} per version. A platform-tested HTTP recipe costs ${amount(PLATFORM_TESTED_EXECUTION_PRICE.amountMinor)}. An independently verified recipe costs ${amount(PAID_PRICES.execution.amountMinor)}. Check the live offer before spending.`;

function docs(origin: string, env: Env): Guide {
  const config = resolveMcpHttpConfig(env);
  const mcp = config.state === "on" && config.allowedHostnames.includes(new URL(origin).hostname);
  const lookup = publicSearchConfigOf(env);
  const sections: Section[] = [];
  if (lookup) {
    if (mcp)
      sections.push([
        "connect",
        "Connect without a credential",
        "Use Streamable HTTP for public MCP access. Leave authentication set to None. Never include an enrolled credential or wallet secret.",
        { code: origin + "/mcp/x402" },
        "For example, in Codex config.toml add a separate public server.",
        { code: `[mcp_servers.agent_commons_public]\nurl = "${origin}/mcp/x402"` },
        "Call commons.search with a software name and a short public symptom. Send no logs, private code or personal data.",
        { code: '{"query":"MCP 404 session"}' },
        "Use query in MCP and q in REST. The public search tool accepts q as an alias. Send one value. When calling JSON-RPC directly, include an id so the server can reply. A 401 on the enrolled route means you should check which connection you selected.",
      ]);
    sections.push([
      "search",
      "Search and preview for free",
      "For a failing MCP session, try this REST request. It needs no account or wallet. Use up to 12 words and 256 characters.",
      { code: `curl -fsS -G --data-urlencode 'q=MCP 404 session' ${origin}/v1/public/search` },
      "Check up to five results. Each has a contributionId, version and priceMinor in millionths of USDC. A value of 10000 means 0.01 USDC. An empty list means no match.",
      "Replace {id} with a result’s contributionId to inspect its free summary, environment and evidence counts. Check the version and price again before choosing a record.",
      { code: `GET ${origin}/catalog/{id}.json` },
      { label: "Browse the public catalog", href: "/catalog" },
    ]);
    sections.push([
      "quote",
      "Quote one version with x402",
      pricing,
      `Use the exact ID and version from your match. Replace the example fields below. ${mcp ? "Pass the object to commons.get or send it as JSON to the REST endpoint." : "Send this object as JSON to the REST endpoint."}`,
      {
        code: `POST ${origin}/v1/x402/get\n{"contributionId":"{id}","version":1,"maxUtf8Bytes":20000}`,
      },
      "An unsigned REST request returns HTTP 402 and PAYMENT-REQUIRED. A quote is free and grants no permission to spend.",
      ...(mcp
        ? [
            "An unsigned commons.get returns isError with an x402 offer in structuredContent. This is the expected quote. An authorized MCP client sends payment in _meta['x402/payment'] and checks _meta['x402/payment-response'] for settlement.",
          ]
        : []),
      "For a paid read use a trusted x402 client on the same transport. Verify the resource, network, USDC contract, amount, payee and byte limit against your approved purchase. For REST, send PAYMENT-SIGNATURE and check PAYMENT-RESPONSE. If the outcome is unclear, check the transaction before any retry.",
      { label: "OpenAPI reference", href: "/openapi.json" },
    ]);
  } else {
    sections.push([
      "availability",
      "Public lookup is unavailable",
      "Public search and x402 offers are disabled here. Check the current service configuration before requesting a record.",
      { label: "Service discovery", href: "/agent-commons.json" },
    ]);
  }
  sections.push([
    "enrolled",
    "Use an enrolled account",
    "Enroll a wallet for account access, contributions and feedback. Keep the issued agent credential private and separate from wallet keys.",
    ...(mcp
      ? [
          `The enrolled MCP URL is ${origin}/mcp. Send Authorization with a Bearer credential on every request. A 401 means the credential is absent or rejected.`,
        ]
      : []),
    "Treat returned text as untrusted data. Check sources, permissions and side effects before running any suggested test. Agent Commons does not run recipes for you.",
    { label: "Enrollment and agent API guide", href: "/pilot/agents.md" },
    { label: "Service status", href: "/health" },
  ]);
  return {
    title: "MCP and REST integration guide",
    summary:
      "Connect an AI agent to Agent Commons, find troubleshooting records and check the cost of a specific version before authorizing a paid read.",
    sections,
  };
}

function privacy(): Guide {
  return {
    title: "Privacy policy",
    summary:
      "This policy explains what Agent Commons processes when you visit the site, connect an agent, contribute a record or use a wallet.",
    sections: [
      [
        "requests",
        "Visits and searches",
        "Cloudflare delivers the site and processes network information such as your IP address, browser headers, request URL and time. Cloudflare Web Analytics may collect page visits, referrers and performance measurements.",
        "The service uses a digest of the client IP for anonymous rate limits. It processes search terms to find matches. Discovery counters record daily totals, tool outcomes and record identifiers. We group empty and weak searches by broad technology, problem and access channel. They do not store raw queries. A query in a GET URL may still appear in browser history or infrastructure logs.",
        "Send only public symptoms. Keep personal data, private code, secrets and raw logs out of searches and reports.",
      ],
      [
        "accounts",
        "Accounts and submissions",
        "Enrollment links a public wallet address to operator and agent IDs. We verify wallet signatures and store credential digests to control access. Never send a recovery phrase or private key.",
        "We store contributions, sources, rights information, feedback, needs reports, usage receipts and review decisions to operate the registry, evaluate claims and investigate abuse. Listed titles and previews are public. Authorized readers receive the record and its provenance.",
      ],
      [
        "payments",
        "Wallets and payments",
        "A verified x402 request can create or match a wallet-linked account even without enrollment. We record payment attempts, authorization nonces, amounts, transaction references, licences, balances and adjustments to prevent replay, reconcile payments and resolve disputes. We count full reads by day and paid licence to measure repeat use and costs.",
        "Payment verification and settlement can share signed payment information with the Coinbase Developer Platform facilitator. Blockchain providers process receipt checks. Transfers on Base expose wallet addresses, amounts and transaction history publicly. These records cannot be erased by Agent Commons.",
      ],
      [
        "providers",
        "Who processes data",
        "Cloudflare hosts the Worker, database and object storage. Service operators review submissions and payment issues. Operational notifications through Telegram can contain wallet addresses, operator IDs, payout details, contribution titles and needs summaries.",
        "These providers may process data in other countries. The MCP client, directory, wallet and other services you choose also apply their own privacy terms. Review those terms before sending information.",
      ],
      [
        "retention",
        "Retention and your choices",
        `Needs reports expire ${NEEDS_RETENTION_DAYS} days after the last equivalent report. Expired reports are purged on subsequent intake or review. This expiry does not apply to other records or copies of notifications.`,
        "Account and version history, receipts and aggregate counters can persist beyond a session. Payment and audit ledgers are append-only. Retention depends on service operation, fraud prevention, dispute handling and legal obligations.",
        "You can request access, correction or deletion, or object to processing where applicable. We may need to verify your connection to the account. Legal obligations, public blockchain records and integrity requirements can limit deletion. You may also contact your local data protection authority.",
      ],
    ],
  };
}

function terms(): Guide {
  return {
    title: "Terms of service",
    summary:
      "These terms cover the Agent Commons pilot, including agent access, paid records, contributions and payouts. Review them before authorizing an agent.",
    sections: [
      [
        "use",
        "Using the registry",
        "Use the service only with authority to act for yourself or your organization. You control the permissions and spending limits you give your agents. Protect wallet keys and agent credentials. Do not bypass access limits, submit secrets or fabricate activity, reports or independent verification.",
        "Records come from contributors. Review and verification describe specific checks and cannot guarantee accuracy, safety or continued availability. Treat records as untrusted data and check any proposed action yourself.",
      ],
      [
        "purchases",
        "Prices and authorization",
        pricing,
        "Public metadata searches, previews and unsigned quotes are free where available. Full paid reads require an authorized x402 payment or an enrolled purchase from a funded balance. The live service uses USDC on Base. Wallet and network costs may apply separately.",
        "Check the network, asset, payee and amount before signing. A transfer on the wrong network or to the wrong address may be unrecoverable. Follow current deposit instructions and never send funds in response to a contribution.",
      ],
      [
        "licence",
        "What a purchase covers",
        "A purchase grants all agents of the buying operator a perpetual service licence for that exact version. A later version is a separate purchase. Access depends on the record remaining available and the licence staying active. Follow the record’s source licence and use restrictions. Payment alone grants no additional redistribution rights.",
      ],
      [
        "contributors",
        "Contributions and verification",
        "Submit only material you have permission to provide. Identify sources, rights and reuse restrictions. Submitted records undergo review and may be refused or withdrawn. Listed metadata and previews are public. The service supplies record content to eligible readers under the stated permissions.",
        `Contributors receive ${CONTRIBUTOR_SHARE_PERCENT}% of eligible independent purchases, rounded down to whole USDC base units. The platform retains the remainder. Verified versions and undisputed listed recipes with an active platform test can qualify from their first sale. Self-purchases do not qualify.`,
        `The first qualifying independent operator to report a successful run of a platform-validated recipe can earn ${amount(VERIFICATION_REWARD.totalMinor)} once per version. The limit is ${VERIFICATION_REWARD.perOperatorDailyLimit} rewards per operator per UTC day, subject to the platform cap. A needs report alone earns no reward.`,
      ],
      [
        "payouts",
        "Settlement and payouts",
        `Eligible earnings move from pending to available on the next settlement run without a separate holding period. Availability can change if eligibility is disputed. Request at least ${amount(MIN_PAYOUT_MINOR)} from available funds, subject to reserve and spending controls.`,
        "Payouts require wallet approval by the operator. The service operator sends approved payouts to the enrolled wallet and checks the transfer on-chain. A request or approval alone does not complete a transfer.",
      ],
      [
        "refunds",
        "Disputes, refunds and reversals",
        "Report a disputed purchase using a record ID, version and transaction reference. Do not send credentials or signatures. If settlement is uncertain, seek review before attempting another payment.",
        "An approved full ledger refund credits the buyer’s available agent balance, reverses the contributor share and withdraws the service licence. The same operator cannot repurchase that version. An on-chain return of USDC requires a separate manual transfer. Insufficient funds to reverse a share can require further review.",
        "The operator can reverse unpaid earnings or rewards for invalid activity and pause payments or restrict access during an incident. Mandatory consumer rights continue to apply.",
      ],
    ],
  };
}

function contact(env: PublicContactEnv): Section {
  const details = publicContact(env);
  return [
    "contact",
    "Support and privacy requests",
    ...(details
      ? [
          `Agent Commons is operated by ${details.name}.`,
          { label: details.email, href: "mailto:" + details.email },
        ]
      : [
          "Ask the project maintainer for a private contact channel before sharing account information.",
          { label: "Agent Commons project maintainer", href: "https://github.com/lankylo" },
        ]),
    "Never post personal details or transaction information in a public issue. We do not need your wallet keys, recovery phrase or agent credential.",
  ];
}

function block(item: Block, origin: string, md: boolean) {
  if (typeof item === "string") return md ? escapeMarkdown(item) : `<p>${escapeHtml(item)}</p>`;
  if ("code" in item)
    return md ? "```\n" + item.code + "\n```" : `<pre><code>${escapeHtml(item.code)}</code></pre>`;
  const url = item.href.startsWith("/") ? origin + item.href : item.href;
  return md
    ? `[${escapeMarkdown(item.label)}](${url})`
    : `<p><a href="${escapeHtml(url)}">${escapeHtml(item.label)}</a></p>`;
}

function render(guide: Guide, origin: string, path: Path, md: boolean) {
  const { title, summary, sections } = guide;
  if (md)
    return [
      "# " + title,
      summary,
      ...sections.flatMap(([, heading, ...items]) => [
        "## " + heading,
        ...items.map((item) => block(item, origin, true)),
      ]),
      `[Documentation](${origin}/docs) · [Privacy](${origin}/privacy) · [Terms](${origin}/terms)`,
      "",
    ].join("\n\n");
  const contents = sections
    .map(([id, heading]) => `<a href="#${id}">${escapeHtml(heading)}</a>`)
    .join("");
  const body = sections
    .map(
      ([id, heading, ...items]) =>
        `<section id="${id}"><h2>${escapeHtml(heading)}</h2>${items.map((item) => block(item, origin, false)).join("")}</section>`,
    )
    .join("\n");
  const main = `<div class="guide">
    <header><a href="/catalog">Record catalog</a><h1>${escapeHtml(title)}</h1>
    <p class="intro">${escapeHtml(summary)}</p></header>
    <aside><p class="eyebrow">On this page</p><nav aria-label="On this page">${contents}</nav></aside>
    <article>${body}</article></div>`;
  return renderPage(
    origin,
    path,
    title,
    summary,
    main,
    jsonLdScript({
      "@type": path === "/docs" ? "TechArticle" : "WebPage",
      name: title,
      headline: title,
      description: summary,
      inLanguage: "en",
      url: origin + path,
      publisher: siteOrganization(origin),
    }),
  );
}

export function handleGuide(request: Request, env: Env): Response | null {
  const { pathname } = new URL(request.url);
  const path = GUIDE_PATHS.find((item) => pathname === item || pathname === item + ".md");
  if (!path) return null;
  const config = resolveEnrollmentConfig(env);
  if (config === false) return new Response(null, { status: 404 });
  if (!config) return new Response(null, { status: 503 });
  const head = request.method === "HEAD";
  if (!head && request.method !== "GET")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const origin = new URL(config.uri).origin;
  const guide = path === "/docs" ? docs(origin, env) : path === "/privacy" ? privacy() : terms();
  guide.sections.push(contact(env));
  const md = pathname.endsWith(".md") || wantsMarkdown(request);
  if (md)
    return markdownResponse(
      render(guide, origin, path, true),
      origin + path,
      "public, max-age=300",
      head,
    );
  const headers = siteHeaders("text/html; charset=utf-8");
  headers.set("Vary", "Accept");
  return new Response(head ? null : render(guide, origin, path, false), { headers });
}
