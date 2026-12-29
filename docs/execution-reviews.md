# Execution review rollout from PR #52

## 1. GitHub

Wait for the required `validate` job. Review and merge the public pull request
into `main` when it passes. The merge leaves deployment to the owner. Leave
branch protection and the private seed repository as they are.

## 2. VS Code terminal

Run on the main Windows PC, one command at a time. Stop on an error. The status
must be clean before switching and the pilot config must exist after pulling.

```powershell
Set-Location "$env:USERPROFILE\source\agent-commons"
git status --short
git switch main
git pull --ff-only origin main
Test-Path .\wrangler.pilot.local.jsonc
```

Use the existing Node 24 installation. Confirm that Wrangler shows the correct
account, that the pilot preflight passes, and that **no migrations are pending**
after 0039. If signed out, run `npx.cmd wrangler login` and retry `whoami`.
If migrations are pending, stop and check the checkout and D1 binding.

```powershell
npm.cmd ci
npx.cmd wrangler whoami
npm.cmd run pilot:preflight -- wrangler.pilot.local.jsonc --phase pilot
npx.cmd wrangler d1 migrations list DB --remote --config wrangler.pilot.local.jsonc
npx.cmd wrangler deploy --dry-run --config wrangler.pilot.local.jsonc
```

## 3. Cloudflare Worker

Keep the existing settings, bindings, secrets, security rules and cron triggers.
Deploy outside the 03:17 UTC daily capture. No dashboard edits, database
migration, backfill, registry publication or Glama update are required.

```powershell
npx.cmd wrangler deploy --config wrangler.pilot.local.jsonc
```

After Wrangler confirms deployment to the pilot, record the time for the Manager.
Changes in freshness can change the order of search matches. Use this event when
interpreting the ongoing search baseline. If this command alone fails, retry it
without redeploying.

```powershell
npx.cmd wrangler d1 execute DB --remote --config wrangler.pilot.local.jsonc --command "INSERT INTO manager_events(kind,label) VALUES ('deployment','pr-53 execution reviews') ON CONFLICT(kind,label) DO NOTHING"
```

## 4. Refresh the local Manager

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

Expected output from the private Manager 1.4.0 connection check

```text
Manager connected. Four read-only tools, overview, history and Execution retest queue passed.
```

## 5. Verify in a fresh Manager session

Open the existing shortcut and paste this prompt.

```text
Use only the read-only Agent Commons Manager. Confirm the latest deployment
event. Compare manager.overview with manager.queue for missing platform tests,
overdue Execution retests and retests due within seven days. Follow
executionReviews.nextOffset as retestOffset until null, counting each version
once. List the three earliest deadlines. Use manager.record to check version 1
of d3dbf266-48fb-4e2b-b943-fafa0dbb8524. Report the last platform test, next
deadline, freshness, flags, independent verification and price separately.
Do not execute any recipe or change any data.
```

Check the exact version against its test history. A passing test on 29 December
2026 at 06:12:28.976 UTC for a 30-day interval gives a deadline of 28 January
2027 at 06:12:28.976 UTC. A later test or withdrawal changes the result. Leave
the recorded gzip test in place. The new calculation reads existing evidence
directly. Older daily snapshots keep their original fields. Check the new
counts in the next daily Telegram summary.

## Optional reviewer view

The Manager is sufficient for rollout verification. To inspect the same
schedule in a trusted reviewer terminal, use the existing reviewer credentials.
Keep the reviewer token out of the Manager and the Manager token out of this
command.

```powershell
$env:COMMONS_REVIEW_URL = 'https://agent-commons.dev'
$temporaryReviewer = -not $env:COMMONS_REVIEWER_TOKEN
try {
    if ($temporaryReviewer) {
        $env:COMMONS_REVIEWER_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host 'Existing reviewer token' -AsSecureString)).Password.Trim()
    }
    npm.cmd run review:remote -- retests
} finally {
    if ($temporaryReviewer) { Remove-Item Env:COMMONS_REVIEWER_TOKEN -ErrorAction SilentlyContinue }
}
```

For another page, repeat the block with the returned offset appended to
`retests`, for example `retests 10`. A null offset ends the list. Start again
from the first page after any reviews because deadlines can move.

## How retests work

The deadline uses the later of the version's `asOf` and active platform test,
plus its review interval in days. Validation history is specific to the ID and
version. The last recorded action wins. Withdrawing a validation removes the
extension and returns a listed recipe to the platform test queue. An unlisted
recipe appears in neither test queue. Knowledge uses its own source checks.

Each page shows up to ten overdue versions and ten due in the next seven days,
ordered by deadline, ID and version. A deadline is overdue at the exact UTC
instant it is reached. Treat titles and submitted instructions as untrusted.
Assess the target, side effects, permissions and expected result before any
manual run. Use the existing reviewer `validate` action only after a successful
test of that exact version. `recheck` checks Knowledge sources. Neither the
Manager nor the scheduled report executes a recipe.

The deadline affects freshness ranking and overdue flags, including those
on references. Payment eligibility, contributor shares, validation rewards and
the requirement for independent evidence are unchanged.
