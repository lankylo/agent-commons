# Browser access and quote timing

The public REST routes support cross-origin browser clients without cookies or bearer credentials. Use Fetch with `credentials: "omit"`. Validate the quoted record and complete payment terms before asking a wallet to authorize a purchase. Never embed private keys in a page.

| Route | Browser methods | Allowed request headers beyond the browser defaults |
| --- | --- | --- |
| `/v1/public/search?q=...` | GET | Content-Type, If-None-Match |
| `/catalog/{contributionId}.json` | GET, HEAD | Content-Type, If-None-Match |
| `/v1/x402/get` | POST | Content-Type, PAYMENT-SIGNATURE, X-Agent-Commons-Source |

The Worker handles OPTIONS for these routes without a database call. Browser scripts can read `PAYMENT-REQUIRED` on HTTP 402 and `PAYMENT-RESPONSE` after a settlement, as well as `Retry-After` and `Server-Timing`. A signed retry still needs the exact record fields. Keep the response private. The MCP, account, enrollment and reviewer routes retain their existing policies.

## Compare from one Codespace

Wait for the outstanding Lumière test to finish before deploying. Check its [request status](https://lumierepaycheck.org/v1/dispute?url=https%3A%2F%2Fagent-commons.dev%2Fv1%2Fx402%2Fget) with GET. Check that the latest paid test occurred after the request and was delivered. If the test failed, inspect the [receipts](https://lumierepaycheck.org/v1/test-receipts?url=https%3A%2F%2Fagent-commons.dev%2Fv1%2Fx402%2Fget) first. A new POST would request another test.

With the new checkout and dependencies installed, **before deployment** run the following against the old Worker.

```bash
npm run quote:check -- --baseline
```

Save the median. Deploy with the existing pilot configuration. **After deployment** run the following in the same terminal.

```bash
npm run quote:check
```

Each invocation requests three unsigned quotes for the same explicit public sample version. The requests carry the operator test marker for the demand report. Discovery totals still count the probes. The command never signs, pays, follows redirects or requests a paid record body. The second invocation first checks the browser preflight for JSON and PAYMENT-SIGNATURE. It also checks exposure of the payment and timing headers, and the no-store directive. The operator marker is only on the Node probes. Browser clients should omit it.

Expect three HTTP 402 responses per run. Compare the median client time to response headers in milliseconds. The three observations give a quick comparison and can vary with routing and load. The server metrics on each new quote measure elapsed Worker time.

- `limit` covers entry through the database rate limits.
- `lookup` covers the combined listing and price query.
- `quote` covers entry through building the challenge and already includes both stages.

The client time includes transport. Worker timers can have coarse resolution between I/O events. Optional counters run in the background and may lag or be lost. The payment and ledger operations remain synchronous on the paid path. If preflight fails, check the deployed version and Cloudflare security events for that exact OPTIONS path before changing any zone rule. Keep placement unchanged while comparing.
