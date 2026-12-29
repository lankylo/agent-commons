import { resolveEnrollmentConfig } from "../enrollment/routes";
import { PAYMENT_CURRENCY } from "../payments/pricing";
import { X402_GET_PATH, x402ConfigOf, type X402Env } from "../payments/x402";
import { resolvePilotMode } from "../pilot/mode";
import { observe, TEST_HEADER } from "../registry/demand";
import { countDiscovery, countSkill, skillSource } from "../registry/discovery-usage";
import { normalizeQuery, tokenizeQuery } from "../registry/search";
import { readBoardSnapshot, type BoardEnv } from "./board";

export const PUBLIC_SEARCH_PATH = "/v1/public/search";
export const PUBLIC_SEARCH_LIMIT = 5;

interface PublicSearchEnv extends BoardEnv, X402Env {
  readonly PILOT_MODE?: string;
}

export function publicSearchConfigOf(env: X402Env & { readonly PILOT_MODE?: string }) {
  if (resolvePilotMode(env.PILOT_MODE) !== "off") return null;
  const config = x402ConfigOf(env);
  return config.mode === "on" ? config : null;
}

const publicWords = (text: string) =>
  new Set(
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu),
  );

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** Search the same listed metadata as the public board, using only public words for matching. */
export async function handlePublicSearch(
  request: Request,
  env: PublicSearchEnv,
  source: "restSearch" | "mcpSearch" = "restSearch",
): Promise<Response | null> {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname !== PUBLIC_SEARCH_PATH) return null;

  const enrollment = resolveEnrollmentConfig(env);
  const x402 = publicSearchConfigOf(env);
  if (enrollment === false || !x402) return new Response("Not Found", { status: 404, headers });
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { ...headers, Allow: "GET" },
    });
  }
  if (!enrollment || !env.DB) return new Response("Service Unavailable", { status: 503, headers });

  const params = searchParams.getAll("q");
  const query = params.length === 1 ? tokenizeQuery(params[0]) : null;
  if (!query?.ok) {
    const message = query?.issue.message ?? "Provide one q query parameter.";
    return Response.json({ error: { code: "invalid_query", message } }, { status: 400, headers });
  }

  const { groups } = normalizeQuery(query.tokens);
  try {
    const { board } = await readBoardSnapshot(env.DB, env, env.NOW?.() ?? new Date());
    const ranked = board.records
      .filter((record) => record.priceMinor > 0)
      .map((record) => {
        const title = publicWords(record.title);
        const categories = publicWords(`${record.topic} ${record.family} ${record.contentType}`);
        const matches = groups.filter((forms) =>
          forms.some((word) => title.has(word) || categories.has(word)),
        ).length;
        const titleMatches = groups.filter((forms) => forms.some((word) => title.has(word))).length;
        return { record, matches, titleMatches };
      })
      .filter(({ matches }) => matches > 0)
      .sort((a, b) => b.matches - a.matches || b.titleMatches - a.titleMatches)
      .slice(0, PUBLIC_SEARCH_LIMIT);
    const best = ranked[0];
    if (!best || best.matches * 2 <= groups.length) {
      await observe(env, request, {
        event: best ? "weak" : "empty",
        channel: source === "mcpSearch" ? "mcp" : "rest",
        query: params[0]!,
      });
    }
    const results = ranked.map(
      ({
        record: { contributionId, version, title, family, contentType, status, priceMinor },
      }) => ({
        contributionId,
        version,
        title,
        family,
        contentType,
        status,
        priceMinor,
      }),
    );

    await countDiscovery(env, source, results, request.headers.get(TEST_HEADER) === "1");
    if (skillSource(searchParams)) await countSkill(env, "searches");
    return Response.json(
      {
        schemaVersion: "public-search/v1",
        purchase: {
          method: "POST",
          url: new URL(X402_GET_PATH, enrollment.uri).href,
          currency: PAYMENT_CURRENCY,
          decimals: 6,
          network: x402.network,
        },
        results,
      },
      { headers },
    );
  } catch {
    return new Response("Service Unavailable", { status: 503, headers });
  }
}
