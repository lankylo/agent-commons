# Public MCP rollout for registry version 0.1.4

## 1. GitHub and Codespaces

Merge the PR after Validate passes. Open the existing public Agent Commons Codespace
with the ignored pilot config. Run each block only after the previous one succeeds.

```bash
cd /workspaces/agent-commons &&
git switch main &&
git pull --ff-only &&
npm ci &&
test -s wrangler.pilot.local.jsonc &&
npx wrangler whoami
```

If the file is missing, use the Codespace containing the original private config.
If Wrangler needs authentication, run `npx wrangler login` and check `whoami` again.

## 2. Cloudflare

```bash
npm run pilot:preflight -- wrangler.pilot.local.jsonc --phase pilot &&
npx wrangler d1 migrations list DB --remote --config wrangler.pilot.local.jsonc
```

For an installation already running PR #44, expect only `0035_mcp_auth.sql` pending.
Review any other pending migration before proceeding. The migration adds two zero-default
columns compatible with the previous Worker. Keep the existing variables and secrets.

```bash
npx wrangler d1 migrations apply DB --remote --config wrangler.pilot.local.jsonc &&
npx wrangler deploy --config wrangler.pilot.local.jsonc
```

Check the protected endpoint without a credential. The test header excludes this request
from the MCP activity counters. This check lists no data and sends no payment.

```bash
curl -sS -i -H 'X-Agent-Commons-Test: 1' \
  -H 'Accept: application/json, text/event-stream' \
  --json '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  https://agent-commons.dev/mcp
```

Expect HTTP 401, the Bearer challenge, an onboarding link and `error.details.publicMcp`
set to `https://agent-commons.dev/mcp/x402`. The protected route remains protected.
Check the [reviewer report](api.md#reading-remote-mcp-activity) and the next scheduled
Telegram digest. Older 401s remain unclassified.

## 3. Glama

Open [Glama Admin](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons/admin).
In Test Profile select `https://agent-commons.dev/mcp/x402` and Authentication Type **None**.
Leave credentials empty, save and run the test again. Confirm the public profile is healthy
and offers `commons.search` and `commons.get`. If the URL is unavailable, publish the registry
version below, allow Glama to refresh and retry. Keep Bearer authentication on any enrolled
`/mcp` connection. Paid retrieval still uses x402.

## 4. Official MCP Registry

Check `command -v mcp-publisher`. If missing, the following installs the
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

Expect `0.1.4` with `/mcp/x402` first and a required secret Authorization header only
on the second remote, `/mcp`. The Worker card has its own runtime version. Existing
client configurations can retain the old URL. Compare missing-header 401s, public tool
lists and successful searches over comparable full UTC days after directories refresh.
These counts include automation and do not identify individual clients.
