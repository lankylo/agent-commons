# Public MCP rollout for registry version 0.1.5

## 1. GitHub and Codespaces

Merge the PR after Validate passes. Open the existing public Agent Commons Codespace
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

PR #45 already applied migration 0035. This update needs no database migration,
new secrets or changes to bindings. Preserve the existing pilot config.

```bash
npm run pilot:preflight -- wrangler.pilot.local.jsonc --phase pilot &&
npx wrangler deploy --config wrangler.pilot.local.jsonc
```

After deployment check the two tool titles with a marked metadata request.
The response can be JSON or an event stream. No tool is invoked.

```bash
curl -fsS -H 'X-Agent-Commons-Test: 1' \
  -H 'Accept: application/json, text/event-stream' \
  --json '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
  https://agent-commons.dev/mcp/x402
```

Expect `commons.search` titled “Troubleshoot CI failures, runtime exceptions and dependency
conflicts” and `commons.get` titled “Retrieve sourced software fixes and diagnostic recipes
using x402”. The [website card](https://agent-commons.dev/.well-known/mcp.json) should still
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

Expect active version `0.1.5` with exactly one remote, `https://agent-commons.dev/mcp/x402`,
and no Authorization header. The Worker runtime version is separate. Configured enrolled
clients can continue to use `/mcp` directly.

## 4. Glama

1. Allow one [hourly registry sync](https://glama.ai/mcp/faq#faq-submit-mcp-connector).
2. Check the [listing](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons)
   and its Inspector link. Both must use `https://agent-commons.dev/mcp/x402`.
3. Open [Admin](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons/admin)
   → Test Profile. Set Authentication Type to **None**, leave credentials empty and
   save if needed. Run Test Connection. Look for a fresh Healthy result and both tools.
4. Check the [search tool](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons/tools/commons.search)
   separately. If the connector still points to `/mcp`, or search shows “Your API key” or
   “Charges for calls”, send [Glama support](https://glama.ai/support) the listing URL,
   registry version and screenshot. Search and unsigned quotes need no credentials.
   Keep the paid retrieval terms intact.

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
