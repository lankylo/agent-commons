# Agent Commons seller setup

Run this once in the public **agent-commons** Codespace as the operator of `agent-commons.dev`. Keep the same Codespace until the claims are confirmed and the editing credential is backed up. The helper targets this domain and its existing 402 Index listing only.

## 1. Prepare when you can deploy

After merging, open the Codespace terminal. Use Node 24 and the existing ignored production config. Stop if the file is missing, Wrangler shows the wrong account or Git reports a conflict.

```bash
cd /workspaces/agent-commons
git switch main && git pull --ff-only
npm ci
test -s wrangler.pilot.local.jsonc && git check-ignore wrangler.pilot.local.jsonc
npx wrangler whoami
```

If Wrangler needs authorization, run `npx wrangler login` and check again. Do not copy the template over your production config. No database change, new Worker secret, MCP publication or wallet signature is required.

```bash
npm run sellers -- prepare
```

This starts the [402 Index claim](https://402index.io/verify) and the [free Alalanet claim](https://alalanet.com/sellers). Complete 402 Index verification within **72 hours**. The helper saves each response with owner-only permissions under Git-ignored `.wrangler/sellers/`. A rerun reuses the files. Do not run concurrent copies.

**Keep `402index.json` private.** Back up its `verification_token` in your password manager before deleting or rebuilding the Codespace. It controls future listing edits. Never put the token, the response files or a screenshot of them in chat, GitHub, Wrangler or Cloudflare. The helper checks the returned SHA-256 hash before printing the public settings.

If the helper cannot identify the Alalanet public line, open **only** `.wrangler/sellers/alalanet.json` locally. Find the one line explicitly designated for publication by Alalanet. Save just that line in `.wrangler/sellers/alalanet-line.txt` without quotes or the `line:` prefix, then rerun `prepare`. Never guess a value. Stop if the instructions are unclear or the proof is rejected again.

## 2. Configure and deploy once

Open `wrangler.pilot.local.jsonc` in the editor. Paste the three printed entries just inside the existing `"vars": {`, retaining all other entries. Replace any previous copies of those three keys. Keep the prefixes. The Worker removes them when serving the proofs.

| Public variable | Public HTTPS path | What the verifier receives |
| --- | --- | --- |
| `INDEX402_PUBLIC_PROOF` | `/.well-known/402index-verify.txt` | Only the 64-character hash |
| `ALALANET_PUBLIC_PROOF` | `/.well-known/alalanet.txt` | The exact public challenge line |
| `PAYCHECK_DECLARATION` | `/.well-known/paycheck.json` | When set to `on`, the live Base payee and a POST request using the same exact sample ID, version and byte budget as an empty unsigned quote |

```bash
npm run pilot:preflight -- wrangler.pilot.local.jsonc --phase pilot &&
  npx wrangler deploy --config wrangler.pilot.local.jsonc &&
  npm run sellers -- check
```

The check reads the files without redirects and requests an unsigned 402 quote. Requests to Agent Commons carry `X-Agent-Commons-Test: 1`. The check compares the advertised payee, network, sample and description. It never signs or settles. The declaration contains no paid content.

A 404 can mean missing variables, a different configured enrollment origin, disabled enrollment or paused payments for PayCheck. If a verifier sees a Cloudflare challenge, check **Security → Events** for the exact path and rule. Only if Browser Integrity Check is responsible, go to **Rules → Overview → Configuration Rules** and extend the existing public client exception to cover GET and HEAD for these three exact paths on `agent-commons.dev`. Keep all other security settings in place. Repeat `check` before proceeding.

## 3. Verify ownership and improve 402 Index

```bash
npm run sellers -- verify &&
  npm run sellers -- update-index
```

The first command repeats the live checks, then submits the two proofs for verification. Local `.verified` files let you retry after partial success. The second checks the listed URL, protocol and domain verification before sending the credential only to 402 Index. It updates the name, description and category. Inspect [the listing](https://402index.io/api/v1/services/1ee4375d-7180-44c0-bde8-9584e9cc181f) for `domain_verified`, the Agent Commons name and `developer-tools`. If confirmation is still propagating, retry only `update-index` later. Keep the Alalanet file available for daily rechecks. Ownership does not add Trust Score points.

## 4. Validate Coinbase and request the free Lumière recheck

Run the [Coinbase validator](https://agentic.market/validate) with method POST or use this command. Look for `valid: true` and `simulation.outcome: "accepted"`. Resolve any required failures first.

```bash
curl -fsS --json '{"resource":"https://agent-commons.dev/v1/x402/get","method":"POST"}' \
  https://api.cdp.coinbase.com/platform/v2/x402/validate | python3 -m json.tool
```

Request [Lumière PayCheck's declaration check](https://lumierepaycheck.org/docs/sellers) once. This may queue an independent paid retrieval by the service. The command does not authorize any debit from your wallet. No seller-funded test is needed.

```bash
curl -fsS --json '{"url":"https://agent-commons.dev/v1/x402/get"}' \
  https://lumierepaycheck.org/v1/declaration | python3 -m json.tool
```

Check the [endpoint report](https://lumierepaycheck.org/e?url=https%3A%2F%2Fagent-commons.dev%2Fv1%2Fx402%2Fget) later for paid delivery. A queued check does not guarantee a grade change. Track automated evaluations separately from customer purchases.

## 5. Check the directory after a genuine settlement

[Coinbase discovery](https://docs.cdp.coinbase.com/x402/seller/get-discovered) relies on eligible settlements. A buyer's x402 client should echo the quote's `extensions.bazaar` in the payment payload. Validation alone does not republish the catalog. Check the [merchant catalog](https://api.cdp.coinbase.com/platform/v2/x402/discovery/merchant?payTo=0x080f5ba23c6b0f94981abacee1a4b705edd1909f) and [Agentic Market service](https://api.agentic.market/v1/services/agent-commons-dev). Coinbase can remove resources after 30 days without settlement.

If service fields remain blank or the three body fields still appear optional, use **Feedback** on [Agentic Market](https://agentic.market/) or review and run this [feedback API](https://agentic.market/llms.txt) request once. It sends a message to Coinbase. Adjust the text to match the remaining issues.

```bash
curl -fsS https://api.agentic.market/v1/feedback --json '{
  "source": "agent_api",
  "category": "service_issue",
  "service_id": "agent-commons-dev",
  "message": "Please check metadata ingestion for Agent Commons, POST https://agent-commons.dev/v1/x402/get. The endpoint has a description but the service description, category and tags appear empty. An unsigned empty request returns a sample quote. Paid retrieval requires contributionId, version and maxUtf8Bytes. The Bazaar body schema and https://agent-commons.dev/openapi.json declare all three required. Could you refresh the service metadata, use the display name Agent Commons and check the required flags?"
}'
```

## Recovery

Remove individual public variables and redeploy to disable their files. Removing a file does not revoke an editing token. For an expired unverified claim, confirm expiration first, move the old 402 Index response and any matching marker to private storage, then run `prepare` again. For a lost or exposed active token, follow [402 Index rotation or revocation](https://402index.io/verify). Keep the active response and marker together when restoring or replacing a claim.
