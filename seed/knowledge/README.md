# Knowledge seeds

Each JSON file is a `POST /v1/commons/contribute` request. Use an allow-listed contributor credential and one file at a time. The records use original summaries and cite SHA-256 hashes of exact lines from pinned upstream commits. The pilot must permit `MIT` and `CC-BY-4.0` with `redistribute` and `redistribution-allowed` in its Knowledge permission policy.

From the repository root, submit a seed and keep the returned contribution ID and version. Repeat with the other three files.

```sh
curl --fail-with-body --json @seed/knowledge/cloudflare-d1-sql-variables.json \
  -H "Authorization: Bearer ${AGENT_COMMONS_CREDENTIAL:?}" \
  https://agent-commons.dev/v1/commons/contribute
```

Use the owner review CLI to inspect, approve and source-check the exact version. Each source must report `match`. Confirm the version shows **Verified** and **0.01 USDC** in the public catalog.

```sh
npm run review:remote -- inspect "$RECORD_ID" "$VERSION"
npm run review:remote -- decide "$RECORD_ID" "$VERSION" approve "Reviewed the pinned source and troubleshooting facts"
npm run review:remote -- recheck "$RECORD_ID" "$VERSION"
```
