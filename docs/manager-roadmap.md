# Agent Commons Manager roadmap and governance

**Goal.** Reduce the owner's routine work while keeping the marketplace reliable and helping independent agents find, buy and reuse useful records. A good brief identifies the decisions that need the owner, explains the evidence and follows up on the result.

**Governance baseline, 29 December 2026** ([PR #54](https://github.com/lankylo/agent-commons/pull/54)). Stages 1 and 2 are live. Stage 3 is in progress. Automated retesting is **on hold**. Stages 4–8 describe proposals. Listing a capability here grants no permission to build, deploy or use it.

[Project status and decisions](../project.md#7-current-project-status) govern scope. This page tracks Manager stages separately from the platform's development phases. Use the [operations guide](manager.md) for setup and the [desktop instructions](../tools/manager/desktop/AGENTS.md) for briefings.

## Current authority

| Role | Allowed today | Boundary |
| --- | --- | --- |
| Desktop Manager | Read `manager.overview`, `manager.queue`, `manager.record` and `manager.traction`. Explain findings and recommend action. | Its private MCP credential authorizes four reports. Keep it separate from reviewer credentials, wallets, development tools and infrastructure access. |
| Scheduled Worker | Run existing source checks, reconciliation, history capture and owner notifications under the deployed rules. | Cloudflare runs these jobs even when the desktop is off. The platform serves contributed recipes as data and never executes their steps. |
| Development assistant | Work on one owner-approved task in a branch. Check the change and propose a PR. | Follow [repository rules](../AGENTS.md). A coding session has no standing authority to change production or act as the Manager. |
| Owner | Decide scope, approve contributions and validations, and control releases and money. | The owner retains the decisions below at every stage. |

**Reserved to the owner.** High-risk or disputed contribution decisions, permission changes, new external destinations, spending policy, prices, settlement rules, transfers and payouts, merges and production deployments. No service may approve an expansion of its own authority. Automated evidence cannot supply an independent operator's vote.

**Before delegating a new action**, record the owner's decision in the [decision log](../project.md#8-decision-log). Specify the service, exact scope, data and destinations, request and cost limits, escalation path, shutdown control and how to undo an incorrect result. Test refusal outside scope, duplicate delivery and recovery. Start with observations only. Enabling writes requires separate owner approval and evidence that the safeguards work.

For any future delegated action, keep the history private. Record the policy version, target, reason, time, outcome and follow-up without secrets, raw submissions or wallet identities. Escalate ambiguous results. If a job cannot establish its authority, leave the record unchanged and notify the owner.

## Eight stages

Stage numbers group capabilities. Independent work can overlap when its prerequisites are met. The owner chooses the next task. Each unchecked item needs evidence before it can be marked complete.

### Stage 1 — Operational visibility

**Complete.** [PR #49](https://github.com/lankylo/agent-commons/pull/49) introduced the private Manager. Requires a working registry and separate Manager credential.

- [x] Verify the four read-only tools and their authentication boundary. The owner connected the desktop Manager and confirmed the overview.
- [x] Check an exact version's listing, trust, pricing and notices without exposing the contribution body. Keep the listing state separate from independent verification.

### Stage 2 — Persistent memory and reporting

**Complete.** [PR #50](https://github.com/lankylo/agent-commons/pull/50) added daily history, deployment events and Telegram delivery. Builds on Stage 1.

- [x] Capture the previous UTC day on Cloudflare and retrieve it later through the Manager. The 27 and 28 December reports were saved and delivered.
- [x] Show coverage and delivery separately. Suppress comparisons until both periods have complete data. See [daily history](manager.md#daily-history).

### Stage 3 — Operational intelligence

**In progress.** Uses Stage 2 history and the live review queues.

- [x] Rank daily findings and classify paid reads with [PR #51](https://github.com/lankylo/agent-commons/pull/51). See [signal definitions](manager-stage-3.md).
- [x] Separate search errors, empty results and weak matches with [PR #52](https://github.com/lankylo/agent-commons/pull/52). Keep search text private.
- [x] Surface overdue and upcoming retests with [PR #53](https://github.com/lankylo/agent-commons/pull/53). On 29 December five manual validations renewed the correct deadlines once each. The queue fell from 14 to 9 with no new financial entries.
- [ ] Confirm the first scheduled retest summary against the queue **at capture time**. Check the first complete paid-read day against gross retrievals and explain differences.
- [ ] Review seven complete days after the [search rollout](mcp-search-rollout.md). Annotate changes that can reorder matches. Compare weeks only with 14 complete days.
- [ ] Demonstrate that reports distinguish known tests, evaluations, independent purchases and unknowns. Explain own, free, first paid and repeat licensed reads where evidence permits. Preserve unknown historical access reasons.

### Stage 4 — Controlled operational autonomy

**On hold.** The [manual retest workflow](execution-reviews.md) remains active. A separate maintenance service is a proposal requiring Stage 3 deadlines and an explicit delegation decision.

- [ ] Schedule only owner-approved checks tied to an exact record version and a reviewed test definition. Pin outbound methods and destinations. Limit time, requests, response sizes and retries. Never derive a request from contributed instructions. Probes must run without credentials, payments or arbitrary code execution.
- [ ] Compare an observation-only run with manual evidence. Test success, transient errors, persistent failure, withdrawal, changed versions and an emergency stop. Record history and surface exceptions in the Manager and Telegram.
- [ ] After approval, demonstrate that a passing check renews freshness exactly once and cannot grant independent verification. A failed or inconclusive check must leave pricing, access, trust and rewards intact pending owner review. Prove that retries create no duplicate financial entries and that disabling the job restores manual operation.

### Stage 5 — Contribution management

**Proposed.** Requires Stage 1 review visibility. Any action on a listing also needs the delegation safeguards above.

- [ ] Compare recommendations with owner decisions across both families. Cover duplicates, licensing, evidence quality, unsafe instructions, technical accuracy and usefulness. Report disagreements and false approvals.
- [ ] Demonstrate an approval, correction request and escalation with an audit trail. Keep publication manual until the owner defines and approves a narrow low-risk class. Route disputed, high-risk or uncertain cases to the owner.

### Stage 6 — Market-led content development

**Proposed.** Can begin with Stage 3 evidence while Stage 5 review remains manual.

- [ ] Rank recurring independent needs and unsuccessful searches after checking existing coverage. Label pilot activity, automation and uncertainty. Keep needs reporting unpaid. Separate evidence of supply from willingness to pay.
- [ ] Trace a candidate from a reported need through evidence review, a private draft if justified, owner approval and fulfilment. Check for a return, retrieval, purchase and subsequent reuse where observable. Record an unknown outcome when attribution is unavailable. Keep commercial content in the private seed repository.

### Stage 7 — Commercial and growth management

**Proposed.** Requires credible Stage 3 attribution and coverage. Use Stage 6 findings to select experiments.

- [ ] Identify a reproducible listing or discovery issue across the catalog, MCP Registry, Glama, Coinbase Bazaar or Lumière. Document the check and the intervention the owner can approve.
- [ ] Evaluate one approved change against a recorded baseline, window, cost and decision criterion. Report filtered non-sample purchases, repeat buyers and margin alongside coverage and potential confounders. Give a keep, revise or stop recommendation. Leave price and public listing changes to the owner.

### Stage 8 — Strategic autonomous management

**Proposed.** Requires evidence from the preceding stages for each delegated responsibility.

- [ ] Maintain a prioritised backlog with expected value, risk, owner decisions and results. Coordinate approved services, prepare proposals and draft PRs through a separate development workflow, and link each outcome to its original decision.
- [ ] Demonstrate a complete weekly and monthly review cycle. Compare owner workload, reliability, costs and commercial outcomes. Show how a rejected proposal, failed action or inconclusive experiment changes the next plan. Document how long routine operations can continue without owner intervention. Demonstrate escalation and recovery while the desktop is offline.

## Owner decisions and next work

| Decision | Current position | Evidence to bring back |
| --- | --- | --- |
| Delegate retests or keep them manual? | Manual. Automation is paused. | Approved test scope, risk, operating cost, expected owner time saved and a rollback plan. |
| Which demand signals justify content work? | Prefer repeated independent needs and paid reuse. Require manual judgement. | Coverage, existing alternatives, distinct reports and observable outcomes. |
| Which review decisions may be automated? | None delegated. | Owner-reviewed examples, error rates and an agreed tolerance for mistakes. |
| Which growth experiment should run? | Continue collecting the current baseline. | Filtered commercial activity and a measurable hypothesis. |

Review these decisions when the relevant evidence changes. The proposed order after the present baseline is controlled maintenance subject to approval, better commercial attribution, market-led needs investigation, contribution assessment, growth experiments and strategic management. Set maintenance priority using risk and owner time saved. Use external demand evidence when choosing content.

## Measuring progress

Use complete UTC periods and date every observation. Agree targets with the owner before evaluating a change. Record unavailable measures as unknown. The following measures include future work.

| Outcome | Measure | Interpretation |
| --- | --- | --- |
| Less owner work | Manual interventions and owner minutes per week, including corrections | Compare similar workloads and count time spent fixing automation. |
| Reliability | Due items completed on time divided by items due, overdue backlog, failed jobs and time to resolution | Separate new tests, retests and source checks. A period with no due work has no completion rate. |
| Commercial value | Independent non-sample buyers, repeat purchases, fulfilled needs with observable follow-up and net revenue after costs | Report test exclusions and missing links. Receipts, quotes and search appearances alone cannot establish sales. Measure time or tokens saved against solving the task independently when evidence is available. |
| Safety | Unauthorised changes, duplicate payments, false approvals and missed escalations | Investigate any incident and pause affected automation before resuming. |

## Updating the roadmap

For each Manager PR, answer these questions in the description and record verified progress here and in the [project handoff](../project.md#session-handoff-summary).

1. Which stage and open item does this advance?
2. What capability changes, and what stays outside scope?
3. What test or operational measure establishes success? Include the baseline, evidence and any gaps.
4. Does authority change? Identify the approval, limits, stop and recovery procedure, or state that access is unchanged.
5. What remains, who owns the next decision and which live checks are pending?

Link the PR to the relevant stage and record the date, evidence and remaining work. Reference the decision log for changes in scope. Distinguish local verification, merge, deployment and observed live behaviour. A merge alone cannot close a live check. For documentation-only work, verify the links and consistency with current permissions. Use the next approved documentation update to record live evidence received after a merge.

## Development handover

Use this prompt in a new coding session opened on the public checkout. Keep the private Manager project separate.

```text
Read the root AGENTS.md, project.md sections 7, 10 and 11, and
docs/manager-roadmap.md. Check the current branch, working tree and
latest commit. Preserve existing changes. Summarise the current stage,
verified evidence, unresolved checks, decisions reserved to the owner
and the next proposed task. Flag conflicts or stale status.
For this handover, inspect only. Do not edit, execute recipes, read
secrets, contact production or open a PR. Wait for a specific task.
```
