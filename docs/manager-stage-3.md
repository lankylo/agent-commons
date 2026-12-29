# Manager signals and read economics

The Worker analyses the previous UTC day at 03:17 using the existing daily trigger.
It saves findings with the immutable snapshot and sends the owner's usual Telegram
summary. The four private tools stay read-only. No desktop session, external model,
new cron, new secret or public MCP publication is needed.

## Windows rollout from PR 50

Merge the reviewed public PR after GitHub's required `validate` check passes.
Use the VS Code PowerShell terminal. Run each command separately and stop on an
error. If Git lists changes, preserve them before switching branches.

```powershell
Set-Location "$env:USERPROFILE\source\agent-commons"
git status --short
git switch main
git pull --ff-only origin main
Test-Path .\wrangler.pilot.local.jsonc
```

Continue only if the file exists. Use the existing pilot config. Verify the
account and ensure only `0038_manager_reads.sql` is pending.

```powershell
npm.cmd ci
npx.cmd wrangler whoami
npm.cmd run pilot:preflight -- wrangler.pilot.local.jsonc --phase pilot
npx.cmd wrangler d1 migrations list DB --remote --config wrangler.pilot.local.jsonc
npx.cmd wrangler deploy --dry-run --config wrangler.pilot.local.jsonc
```

Confirm the D1 migration, then deploy promptly. Log the release only after success.
Avoid the daily capture window. A read during rollout may be unclassified.

```powershell
npx.cmd wrangler d1 migrations apply DB --remote --config wrangler.pilot.local.jsonc
npx.cmd wrangler deploy --config wrangler.pilot.local.jsonc
npx.cmd wrangler d1 execute DB --remote --config wrangler.pilot.local.jsonc --command "INSERT INTO manager_events(kind,label) VALUES ('deployment','pr-51 manager signals') ON CONFLICT(kind,label) DO NOTHING"
```

Check the existing Manager connection. Supply the current token only at the
hidden prompt if the terminal has no environment variable for it.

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

Expect “Manager connected. Four read-only tools plus overview and Stage 3 history
passed.” Close the Manager CLI. Back up and refresh its instructions, retaining
custom edits from the backup if applicable. Keep the existing shortcut and MCP config.

```powershell
$file = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Agent-Commons-Manager\AGENTS.md'
if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Check your Manager folder' }
Copy-Item -LiteralPath $file -Destination "$file.$(Get-Date -Format yyyyMMddHHmmss).bak" -ErrorAction Stop
Copy-Item .\tools\manager\desktop\AGENTS.md -Destination $file -Force
```

After the next 03:17 UTC run, reopen the shortcut and ask for yesterday's
`manager.traction` with `historyDays 1`, findings, read coverage and delivery.
Check `manager.overview` for overdue history after 03:30 UTC. A missing or
partial rollout day may require one more day. Manual previews do not archive
snapshots. If the Worker needs rollback, restore the preceding Worker version
and leave the additive table intact. Counters during rollback may be incomplete.

## Reading the signals

1. **Search changes.** The empty-search warning requires at least 10 unmarked
   searches and 4 misses. It starts at 35%. With seven consecutive usable prior
   days and 35 total searches it uses the larger of 20% or the prior aggregate
   rate plus 15 percentage points. Volume watches start at a prior average of
   10 per day and fire at 40% or less or 2.5 times or more.
2. **Recurring topics.** Up to three broad categories with at least three
   unmarked public or enrolled misses across at least two days in the trailing
   week. No raw search terms are retained.
3. **MCP activation.** Examine 50 or more public initialization requests without
   lists or calls, 50 lists without successful searches or deliveries, or 10
   nonempty searches without read attempts. Two calls lacking outcomes or any
   rejected header deserve investigation. Missing headers alone do not trigger it.
4. **Quoted records.** Up to three listed non-sample versions with 10 unmarked
   quotes across at least two days in seven and no new eligible sale in that
   period. Exclude revoked grants at period end, seed buyers and configured
   internal wallets. Bots and directory checks can remain. There is no linkage
   from a search or quote to an individual purchase.
5. **Contributor engagement.** Count non-seed operators submitting again after
   a prior UTC day and those submitting multiple versions today. Acknowledgements
   are cumulative at capture. A growing inbox says nothing about readership.
6. **Operational health.** Check reconciliation, prior delivery, missing days,
   incomplete counters, reviews, platform tests, sources, payouts and needs.
   A stuck collection queue needs consecutive captures. Investigate growth
   of five or more unacknowledged non-seed notices in one day.
7. **Priorities.** Rank by severity then confidence. Up to three actions appear
   in the daily briefing. Ongoing reminders normally wait seven days. Critical,
   worsening or unsuccessful prior delivery can bring them forward. A severity
   increase or a 50% rise in the signal value counts as worsening.
8. **Timeline.** Use `lastDay.intelligence` and the latest 20 `recentChanges`.
   An unknown observation is never proof of recovery. Query an earlier completed
   day with `through` for detail. A seven-day comparison still needs 14 snapshots.
9. **Read economics.** Each measured full retrieval adds one best-effort D1
   counter update. Exclude unchanged responses and quotes. Classify marked tests,
   internal or seed reads, own reads, paid reads and other reads in that order.
   One operator can share a perpetual version licence across agents. A prior
   receipt establishes earlier access without backfilling volume. A first
   observed paid read can occur on a different day from the sale. Repeat reads
   cause no new payment or contributor share.

`readEconomics` needs complete daily coverage, consistent wallet filter status
and matching gross counts. Compare hypothetical extra gross from perpetual
access (zero), 0.001 USDC per repeat, the original price per repeat or one
original-price renewal per active 30-day band after purchase. The clock starts
at the grant. Skipped bands cost nothing in this model. All scenarios hold
traffic fixed, omit churn and ignore extra charges' fees and shares. Amounts
labelled minor use 1,000,000 units per USDC. Optional `costPerMillionUSDC` is
an owner estimate for all full reads and defaults to unknown. No billing changes.

For a single version, `manager.record.lifetimeNetMinorUSDC` uses the actual
ledger including internal sales. Margin is purchases less refunds, net contributor
shares and net verification rewards, before infrastructure and other costs.
Reward recovery stays unknown when no net reward was recorded. Withdrawals never
count as a second expense. See the [schema and retention](d1-schema.md#manager-read-counts-migration-0038).
