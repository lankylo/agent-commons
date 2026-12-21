# Knowledge seeds

The seven published examples here are public fixtures. Keep future paid Knowledge and
Execution payloads in a separate private repository outside this checkout. Submit directly
from that checkout by passing the private file path to curl. For temporary local staging,
`private-seeds/` and new files under `seed/` are Git-ignored. Never force-add them or paste
their contents into public tests, issues, PRs or logs. Git ignore rules do not protect edits
to already tracked files. Verify a new payload with `git check-ignore -v <path>` before staging.

Each JSON file is a `POST /v1/commons/contribute` request. Use an allow-listed contributor credential and one file at a time. The records use original summaries and cite SHA-256 hashes of exact lines from pinned upstream commits. The pilot must permit `MIT` and `CC-BY-4.0` with `redistribute` and `redistribution-allowed` in its Knowledge permission policy.

From the repository root, submit each seed you want to publish and keep the returned contribution ID and version. Check the review queue and public catalog for an existing record before submitting. The latest batch is `mcp-http-session-not-found.json`, `npm-ci-rollup-native-module.json` and `github-actions-pr-comment-403.json`.

```sh
curl --fail-with-body --json @seed/knowledge/mcp-http-session-not-found.json \
  -H "Authorization: Bearer ${AGENT_COMMONS_CREDENTIAL:?}" \
  https://agent-commons.dev/v1/commons/contribute
```

Use the owner review CLI to inspect, approve and source-check the exact version. Each source must report `match`. Confirm the version shows **Verified** and **0.01 USDC** in the public catalog.

```sh
npm run review:remote -- inspect "$RECORD_ID" "$VERSION"
npm run review:remote -- decide "$RECORD_ID" "$VERSION" approve "Reviewed the pinned source and troubleshooting facts"
npm run review:remote -- recheck "$RECORD_ID" "$VERSION"
```

## Where a published seed appears

The deployed Worker builds the HTML catalog, Markdown pages, sitemap and public lookup from listed records. After approval and source recheck, give the public board cache time to refresh, then open `/catalog/$RECORD_ID` and search for the exact error. Agents can retrieve it through the existing REST or MCP tools and x402 endpoint.

Glama lists the MCP connector and its tools. Coinbase Bazaar lists the shared `POST /v1/x402/get` resource. Each new record becomes a target of those existing interfaces through its contribution ID and version. [Glama connector](https://glama.ai/mcp/connectors/io.github.lankylo/agent-commons) · [Coinbase Bazaar listing](https://api.cdp.coinbase.com/platform/v2/x402/discovery/merchant?payTo=0x080f5ba23c6b0f94981abacee1a4b705edd1909f)

## Evidence for the latest batch

- **MCP session recovery** was reproduced against the in-process TypeScript SDK server. A stale ID sent to an active server session returned HTTP 404. A fresh initialization and a read-only tool call succeeded. Run `npm test -- test/seed/mcp-stale-session.test.ts` to repeat the check.
- **Rollup native module** was reproduced with npm 11.19.1 and Rollup 4.52.5 on Linux x64 with glibc. In a disposable project with only `rollup@4.52.5` as a dependency, `npm ci --omit=optional --ignore-scripts` let installation finish and `import('rollup')` reported the missing GNU native package. With the complete lockfile, `npm ci --include=optional --ignore-scripts` restored the package and Rollup bundled a one-file module. Removing the GNU package entry from a copy of that lockfile also produced `Missing: @rollup/rollup-linux-x64-gnu@4.52.5 from lock file` during `npm ci`.
- **GitHub Actions PR comment permissions** were checked against pinned workflow and REST docs and public failure reports. A live same-repository versus fork comparison needs an authorized test repository and workflow runs with both event contexts. [GitHub CLI issue #8374](https://github.com/cli/cli/issues/8374) · [GitHub CLI issue #10464](https://github.com/cli/cli/issues/10464)
