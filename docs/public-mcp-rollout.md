# Public MCP rollout for registry version 0.1.6

## 1. GitHub and Codespaces

Review the proposed [guide, privacy policy and terms](../src/home/guides.ts) before
publishing. Check retention, Cloudflare settings, the Telegram notification contents,
cross-border processing, payment and refund handling, and the operator contact route
against your actual setup. Confirm the wording with a qualified adviser as appropriate
for your jurisdiction. This change does not change payment behavior or complete the
[real-money checklist](real-money-checklist.md).

Merge the PR after the review and the Validate check pass. Open the existing public Agent Commons Codespace
with the ignored pilot config. Run each block only after the previous one succeeds.

```bash
cd /workspaces/agent-commons &&
git switch main &&
git pull --ff-only &&
npm ci &&
npm run mcp:benchmark &&
test -s wrangler.pilot.local.jsonc &&
npx wrangler whoami
```

If the file is missing, use the Codespace containing the original private config.
If Wrangler needs authentication, run `npx wrangler login` and check `whoami` again.

The [local benchmark](#offline-tool-discovery-benchmark) exercises the same metadata
used by the public Worker. It requires Node.js 24 and no credentials.

## 2. Cloudflare

No D1 migration, new secret, DNS change or binding change is needed. Keep all
existing settings and use the same ignored pilot file as the previous release.

### Public contact details

Both new settings can be left out for now. In that case the pages link to the project
maintainer’s GitHub profile and ask readers to request a private channel. Confirm that
people can actually reach you privately. A monitored address is recommended before
relying on the policy for directory review.

When ready, run `code wrangler.pilot.local.jsonc` and add both lines directly inside
the existing `"vars": {` block. Replace both examples with real **public** values
and keep the existing lines below them. Never paste tokens or wallet credentials.
Do not commit this file.

```jsonc
"PUBLIC_OPERATOR_NAME": "Example Operator",
"PUBLIC_CONTACT_EMAIL": "privacy@example.org",
```

The preflight accepts both or neither. It rejects partial or malformed entries.
Adding or changing the pair later requires another Worker deploy only.

### Deploy and check

```bash
npm run pilot:preflight -- wrangler.pilot.local.jsonc --phase pilot &&
npx wrangler deploy --config wrangler.pilot.local.jsonc
```

Check all three pages, including the support route at the bottom of each. The following
requests read the Markdown versions without enrollment or payment.

```bash
for page in docs privacy terms; do
  curl -fsS -H 'X-Agent-Commons-Test: 1' "https://agent-commons.dev/$page.md" || break
done
```

Open [Docs](https://agent-commons.dev/docs), [Privacy](https://agent-commons.dev/privacy)
and [Terms](https://agent-commons.dev/terms) in a browser. Check the tool metadata next.
The response can be JSON or an event stream. No tool is invoked.

```bash
curl -fsS -H 'X-Agent-Commons-Test: 1' \
  -H 'Accept: application/json, text/event-stream' \
  --json '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
  https://agent-commons.dev/mcp/x402
```

Expect `commons.search` titled “Troubleshoot CI failures, runtime exceptions and dependency
conflicts” and `commons.get` titled “Retrieve sourced software fixes and diagnostic recipes
using x402”. For `readOnlyHint`, `destructiveHint` and `openWorldHint`, in that order,
expect `true, false, false` on search and `false, true, true` on get. A signed get
can settle real USDC. The [website card](https://agent-commons.dev/.well-known/mcp.json) should still
show both URLs, with a required secret header only on the enrolled `/mcp` endpoint.

## 3. Official MCP Registry

```bash
export PATH="$HOME/.local/bin:$PATH"
command -v mcp-publisher
```

If missing, the following installs the
[official Linux x86-64 release](https://github.com/modelcontextprotocol/registry/releases/tag/v1.8.41)
in this Codespace. The checksum is for this exact archive.

```bash
(
  set -eu
  test "$(uname -sm)" = "Linux x86_64"
  tmpdir=$(mktemp -d)
  trap 'rm -rf "$tmpdir"' EXIT
  cd "$tmpdir"
  curl -fsSL -o publisher.tar.gz \
    https://github.com/modelcontextprotocol/registry/releases/download/v1.8.41/mcp-publisher_linux_amd64.tar.gz
  echo '19c312e8ca959461cdcd66dd64439a0cbfba0ba0ad546faf9ab2b69d66955821  publisher.tar.gz' | sha256sum -c -
  tar -xzf publisher.tar.gz mcp-publisher
  install -Dm755 mcp-publisher "$HOME/.local/bin/mcp-publisher"
) && export PATH="$HOME/.local/bin:$PATH"
```

From the repository root, authorize the publishing account `lankylo` through GitHub.
Keep the device code and tokens private. Publish once.

```bash
mcp-publisher validate server.json &&
mcp-publisher login github &&
mcp-publisher publish
```

Confirm the registry result after publication.

```bash
curl -fsS 'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.lankylo%2Fagent-commons/versions/latest' |
  python3 -m json.tool
```

Expect active version `0.1.6` with `websiteUrl` set to `https://agent-commons.dev/docs`,
exactly one remote, `https://agent-commons.dev/mcp/x402`,
and no Authorization header. The Worker runtime version is separate. Configured enrolled
clients can continue to use `/mcp` directly.

## 4. Glama

1. Allow one [hourly registry sync](https://glama.ai/mcp/faq#faq-submit-mcp-connector).
2. Check the [listing](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons)
   and its Inspector link. Both must use `https://agent-commons.dev/mcp/x402`.
3. Open [Admin](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons/admin)
   → Test Profile. Set Authentication Type to **None**, leave credentials empty and
   save if needed. Run Test Connection. Look for a fresh Healthy result and both tools.
4. Recheck Integration readiness. If Glama offers fields for documentation, privacy
   or terms, set them to `https://agent-commons.dev/docs`, `https://agent-commons.dev/privacy`
   and `https://agent-commons.dev/terms`. If the fields are absent and the warning persists,
   include these URLs and the marked tool response in the planned support email. Ask
   Glama to refresh the tool annotations and attach the documentation and privacy links.
   A Healthy result checks connectivity. Directory metadata can refresh separately.
5. Check the [search tool](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons/tools/commons.search)
   separately. If the connector still points to `/mcp`, or search shows “Your API key” or
   “Charges for calls”, send [Glama support](https://glama.ai/support) the listing URL,
   registry version and screenshot. Search and unsigned quotes need no credentials.
   Keep the paid retrieval terms intact.

Claude and ChatGPT directory inclusion require separate applications and review.
This rollout makes no submissions to them.

After two to three full UTC days compare enrolled missing-header 401s, public tool lists,
successful searches, empty results and deliveries in the [reviewer report](api.md#reading-remote-mcp-activity).
These counters include automated traffic and cannot attribute individual calls to a directory.

## Offline tool discovery benchmark

Run `npm run mcp:benchmark` or `npm run --silent mcp:benchmark -- --json`.
Compare the same queries across revisions with a fixed set of 20 synthetic alternatives.
SQLite FTS5 ranks the two public tools and those alternatives by BM25, with English stemming,
any query term and tool name as a tie-breaker. Each run compares the current tool names and
descriptions with and without titles. Smaller ranks are better. A dash (JSON `null`) means
the intended tool did not match a term. Inspect individual regressions as well as top-five counts.

The 18 troubleshooting queries target search and three retrieval queries target get.
These are synthetic examples, independent of traffic and catalog contents. The benchmark
does not simulate a particular directory, model or client. It uses no network, wallet or D1 data.
