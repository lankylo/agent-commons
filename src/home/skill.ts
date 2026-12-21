import { resolveEnrollmentConfig } from "../enrollment/routes";
import type { X402Env } from "../payments/x402";
import { countSkill } from "../registry/discovery-usage";
import type { BoardEnv } from "./board";
import { renderPage } from "./catalog";
import { markdownResponse, wantsMarkdown } from "./markdown";
import { publicSearchConfigOf } from "./public-search";
import { jsonLdScript, siteHeaders, siteOrganization } from "./site";
import { skillName, skillDescription, skillFiles } from "./skill-assets";

const roots = ["/.well-known/agent-skills", "/.well-known/skills"];
const index = {
  skills: [{ name: skillName, description: skillDescription, files: Object.keys(skillFiles) }],
};

function skillPage(origin: string) {
  const title = "Troubleshooting skill for AI coding agents";
  const description =
    "Install a debugging skill for Codex, Claude Code or OpenClaw. Search software errors and preview matches for free. Optional paid reads use x402 on Base.";
  const main = `<div class="catalog-intro">
  <a href="/catalog">Record catalog</a>
  <h1>${title}</h1>
  <p class="fine">Version 1.0.1 · Read-only diagnosis</p>
  <p>When a CI job keeps failing or a dependency upgrade breaks your build, give your agent a way to check for a known cause before it spends more context on another attempt.</p>
  <p><a href="/skill.md">Read SKILL.md</a> · <a href="https://github.com/lankylo/agent-commons/tree/main/skills/${skillName}">Review the package on GitHub</a></p>
</div>
<section class="panel">
  <h2>Install in a project</h2>
  <p>Review the files first. In the project directory, run the command and select your agent, such as Codex, Claude Code or OpenClaw.</p>
  <div class="code"><pre><code>npx skills add lankylo/agent-commons --skill ${skillName}</code></pre></div>
  <p>Start a fresh session. The skill works with permitted HTTPS requests or the <a href="/#x402">public MCP server</a>. Free search needs no wallet or enrollment.</p>
</section>
<section class="panel">
  <h2>Try a troubleshooting task</h2>
  <p>“My MCP client keeps getting 404 Session not found after a server restart. Investigate without spending anything.”</p>
  <p>The agent can search for <code>MCP 404 session</code> and compare a single preview with local evidence. It treats contributed text as untrusted and reports a possible cause and a suggested check. The skill gives no permission to run a recipe or change your project.</p>
  <p>For other examples, browse <a href="/catalog/topics/github-actions">GitHub Actions</a>, <a href="/catalog/topics/nodejs">Node.js and npm</a> or <a href="/catalog/topics/python">Python</a>.</p>
</section>
<section class="panel">
  <h2>What can the agent spend?</h2>
  <p>Zero by default. Search and previews are free. Paid reads require a separate x402 wallet or payment client that enforces the approved payee, Base USDC and a single attempt up to 0.01 USDC per task. Approve the exact purchase in your wallet or use a preauthorised single-use policy. Without these controls the skill stays free.</p>
  <p><a href="/.well-known/skills/${skillName}/references/x402-payments.md">Read the payment checks</a></p>
  <p class="fine">The Worker counts requests for the skill file. The Worker also rejects requests tagged as skill purchases above 0.01 USDC. The optional source marker counts searches, previews, quotes and new purchases in daily totals. These counters store no queries, wallet addresses or session identifiers.</p>
</section>`;
  return renderPage(
    origin,
    "/skill",
    title,
    description,
    main,
    jsonLdScript({
      "@type": "TechArticle",
      headline: title,
      description,
      url: origin + "/skill",
      publisher: siteOrganization(origin),
    }),
  );
}

export async function handleSkill(
  request: Request,
  env: BoardEnv & X402Env & { readonly PILOT_MODE?: string },
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const root = roots.find((path) => pathname.startsWith(path + "/"));
  if (!root && pathname !== "/skill" && pathname !== "/skill.md") return null;
  const enrollment = resolveEnrollmentConfig(env);
  if (enrollment === false || !publicSearchConfigOf(env))
    return new Response(null, { status: 404 });
  if (!enrollment) return new Response(null, { status: 503 });
  const head = request.method === "HEAD";
  if (!head && request.method !== "GET")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const origin = new URL(enrollment.uri).origin;
  const send = (body: string, type: string) =>
    new Response(head ? null : body, { headers: siteHeaders(type + "; charset=utf-8") });
  if (pathname === "/skill" && !wantsMarkdown(request)) {
    const page = send(skillPage(origin), "text/html");
    page.headers.set("Vary", "Accept");
    return page;
  }
  if (root && pathname === root + "/index.json")
    return send(JSON.stringify(index), "application/json");
  // Serve only the three bundled files. Never resolve arbitrary paths or read from storage.
  const file = root
    ? Object.keys(skillFiles).find((key) => pathname === root + "/" + skillName + "/" + key)
    : "SKILL.md";
  if (!file) return new Response(null, { status: 404 });
  if (file === "SKILL.md") {
    if (!head) await countSkill(env, "downloads");
    return markdownResponse(skillFiles[file], origin + "/skill", "no-cache", head);
  }
  return send(skillFiles[file], file.endsWith(".md") ? "text/markdown" : "application/yaml");
}
