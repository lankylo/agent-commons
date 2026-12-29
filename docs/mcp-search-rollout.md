# Public MCP search and Manager rollout

This guide covers PR #52. For an existing PR #52 deployment use the [Execution review rollout](execution-reviews.md).

## 1. GitHub

Review the public pull request and wait for the required `validate` job. Merge
into `main` once it passes. Leave the branch rules enabled. There is no private
seed change. Nothing deploys from the merge.

## 2. VS Code PowerShell

Run on the main Windows PC, one command at a time. Stop on an error. The status
must be clean before switching and the pilot config must exist after pulling.

```powershell
Set-Location "$env:USERPROFILE\source\agent-commons"
git status --short
git switch main
git pull --ff-only origin main
Test-Path .\wrangler.pilot.local.jsonc
```

Use the existing Node 24 installation. Check the Cloudflare login and the bound
pilot database. From the deployed Stage 3 pilot, the only pending migration
should be `0039_search_signals.sql`.

```powershell
npm.cmd ci
npm.cmd run mcp:integration
npx.cmd wrangler whoami
npm.cmd run pilot:preflight -- wrangler.pilot.local.jsonc --phase pilot
npx.cmd wrangler d1 migrations list DB --remote --config wrangler.pilot.local.jsonc
npx.cmd wrangler deploy --dry-run --config wrangler.pilot.local.jsonc
```

The offline suite uses the real MCP HTTP adapter and SDK with synthetic search
results and counters. It covers aliases, rejection and error handling, marked
tests and fixed classification examples. It sends no production calls.

## 3. Cloudflare D1 and Worker

Keep the current secrets, variables, triggers and bindings. Avoid the 03:17 UTC
capture. Confirm the migration and deploy the Worker after it succeeds. Record
the event only after the deployment succeeds.

```powershell
npx.cmd wrangler d1 migrations apply DB --remote --config wrangler.pilot.local.jsonc
npx.cmd wrangler deploy --config wrangler.pilot.local.jsonc
npx.cmd wrangler d1 execute DB --remote --config wrangler.pilot.local.jsonc --command "INSERT INTO manager_events(kind,label) VALUES ('deployment','pr-52 mcp search signals') ON CONFLICT(kind,label) DO NOTHING"
```

## 4. Cloudflare Browser Integrity Check

1. In the `agent-commons.dev` zone, open **Rules → Overview**. Under
   **Configuration Rules**, edit **Agent Commons public API and discovery clients**.
2. Save a local copy of the existing expression. In **Edit expression**, locate
   the path set for **GET and HEAD**. Replace just the `"/health"` entry
   with this fragment, preserving the surrounding braces and all other entries.

```text
"/health" "/" "/index.md" "/docs" "/docs.md" "/privacy" "/privacy.md" "/terms" "/terms.md"
```

3. Check that the exact hostname and the existing POST conditions are unchanged.
   Keep **Browser Integrity Check** off for matching requests only. Save and
   deploy this rule. Leave zone security, rate limits and all other routes alone.
   Do not use a wildcard, bypass the WAF or add the private Manager.
4. Run the read-only check. It sends GET and HEAD with a Python client user
   agent to the eight pages, then checks both endpoints in the discovery JSON.
   It sends no credentials, queries or purchases.

```powershell
node.exe .\tools\check-discovery.mjs
```

Expect all eight pages and both endpoint descriptions to pass. If blocked,
check the exact path and method in Cloudflare Security Events. If only the JSON
is stale, check deployment and allow for caching. Do not relax security globally.
If every request reports a connectivity error and the terminal uses an HTTPS
proxy, try `node.exe --use-env-proxy .\tools\check-discovery.mjs` on Node 24.22.

## 5. Refresh the read-only Manager

Close the Manager CLI. In the same trusted terminal, back up the instructions,
copy the new version and run the connection check. Reapply any personal edits
from the backup. Keep the existing MCP config and desktop shortcut. Only enter
the existing Manager token at the hidden terminal prompt if requested.

```powershell
$file = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Agent-Commons-Manager\AGENTS.md'
if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Check your Manager folder' }
Copy-Item -LiteralPath $file -Destination "$file.$(Get-Date -Format yyyyMMddHHmmss).bak" -ErrorAction Stop
Copy-Item .\tools\manager\desktop\AGENTS.md -Destination $file -Force -ErrorAction Stop
```

```powershell
$temporaryToken = -not $env:AGENT_COMMONS_MANAGER_TOKEN
try {
    if ($temporaryToken) {
        $env:AGENT_COMMONS_MANAGER_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'Existing Manager token' -AsSecureString)).Password.Trim()
    }
    node.exe .\tools\manager\check.mjs
} finally {
    if ($temporaryToken) { Remove-Item Env:AGENT_COMMONS_MANAGER_TOKEN -ErrorAction SilentlyContinue }
}
```

The check expects private Manager 1.3.0, the same four read-only tools, overview
and Stage 3 history. Reopen the shortcut in a new session.

## 6. Glama and official MCP Registry

Use **Test** on the [existing Glama connector](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons).
Keep Streamable HTTP, `https://agent-commons.dev/mcp/x402` and authentication
**None**. A healthy result is enough. If a tool tester is available, an optional
free `commons.search` call with `{"query":"MCP 404 session"}` should return
metadata. An unmarked test contributes to traffic. No signature or payment is needed.

Keep [registry version 0.1.6](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.lankylo%2Fagent-commons/versions/latest).
The public manifest, endpoint and advertised tool schemas are unchanged.
The private Manager version is separate. Do not publish another entry.

## 7. Read the results

Check the next 03:17 UTC capture and its delivery. The deployment day can be
partial. Use the following prompt in a fresh Manager session.

> Use manager.traction with historyDays 1. Check delivery and coverage.
> Separate public lists, search attempts, matches, empty results, input
> errors, internal errors, unexplained outcomes and reads. Show rejected
> credentials separately from missing headers. Which technology and problem
> pairs recur, and what evidence would justify new content?

- The public route accepts `q` as a compatibility alias. Prefer `query`.
  A conflict fails before dispatch. Use a JSON-RPC request ID. Notifications
  with no ID cannot receive a reply. Enrolled tools still need a credential.
- Successful searches include empty results. The Manager flags two or more
  malformed searches in a day or any internal search exception. Unexplained
  outcomes remain separate. Counts measure requests and may include bots.
- The leading ten unmarked groups are ranked by empty count, then weak count.
  The first technology and problem matches win independently. A group with a
  useful label and three or more combined misses and weak matches on at least
  two UTC days in the trailing week merits review. Inspect existing coverage first.
  Enrolled misses combine transports. Legacy totals have no new problem labels.
- Wait for seven complete UTC days of new counters before assessing patterns
  and fourteen for two complete weeks. No automatic backfill. Quotes, including
  gzip quotes, cannot identify buyers or prove intent. Prices, access after
  purchase and contributor payouts are unchanged.

For rollback, restore the previous Worker version and saved rule expression.
Leave migration 0039 in place. The old Worker can still write legacy counters.
Restore the Manager instructions from the backup if needed.
