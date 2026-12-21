import type { BoardRecord } from "./board";

// Editorial copy based on public titles. Never use a contribution body or source text
// as fallback. Exact titles avoid carrying a preview over to a renamed record.
const previews = new Map<string, { environment: string; summary: string }>([
  [
    "Cloudflare D1: too many SQL variables (100 bound parameters per query)",
    {
      environment: "Cloudflare Workers · D1",
      summary:
        "A query works for a small batch and fails as the number of bound values grows. Check the D1 parameter ceiling for this error.",
    },
  ],
  [
    "Codex: limit an MCP server's tools with enabled_tools and disabled_tools",
    {
      environment: "Codex · MCP configuration",
      summary:
        "An MCP server advertises more tools than the task requires. Compare the tool selection settings available to Codex.",
    },
  ],
  [
    "Codex: tool_input_schema_max_bytes compacts large MCP tool schemas (default 5,000 bytes)",
    {
      environment: "Codex · MCP tool schemas",
      summary:
        "Large tool definitions consume context or appear shortened. Check the setting that controls schema compaction.",
    },
  ],
  [
    "Docker Compose: the attribute `version` is obsolete",
    {
      environment: "Docker Compose · compose.yaml",
      summary:
        "Compose warns about an obsolete attribute while loading a project file. Check which configuration format triggers the warning.",
    },
  ],
  [
    'ESLint flat config: the "env" and "extends" keys are not supported',
    {
      environment: "ESLint · flat config",
      summary:
        "ESLint rejects configuration keys that worked in an older project. Check the compatibility of the configuration format.",
    },
  ],
  [
    "ESLint v9: ESLint couldn't find an eslint.config.* file",
    {
      environment: "ESLint v9 · configuration discovery",
      summary:
        "Linting stops after an upgrade because ESLint cannot locate its config file. Check the file discovery rules.",
    },
  ],
  [
    "Frankfurter exchange rate API: v1 and v2 rate endpoints",
    {
      environment: "Frankfurter · currency rates",
      summary:
        "An integration targets the wrong version of the exchange rate API. Compare the v1 and v2 rate endpoints.",
    },
  ],
  [
    "Frankfurter latest USD to EUR rate lookup",
    {
      environment: "Frankfurter · currency rates",
      summary:
        "Retrieve the latest USD to EUR exchange rate from Frankfurter and check the returned currency pair.",
    },
  ],
  [
    "Gemini CLI: MCP resources are listed and read on demand (list_mcp_resources, read_mcp_resource)",
    {
      environment: "Gemini CLI · MCP resources",
      summary:
        "A connected server exposes resources. Check how Gemini CLI lists them and reads individual items on demand.",
    },
  ],
  [
    "Gemini CLI: limit an MCP server's tools with includeTools and excludeTools",
    {
      environment: "Gemini CLI · MCP tools",
      summary:
        "Limit the tools available from a connected server. Compare inclusion and exclusion settings in Gemini CLI.",
    },
  ],
  [
    "Git: push rejected (fetch first) or (non-fast-forward)",
    {
      environment: "Git · remote branches",
      summary:
        "A remote rejects an update to a branch. Check what the fetch-first and non-fast-forward messages mean.",
    },
  ],
  [
    "GitHub Actions: 403 Resource not accessible by integration when commenting on a PR",
    {
      environment: "GitHub Actions · pull requests",
      summary:
        "A workflow can read a pull request but gets a 403 when it tries to comment. Compare token permissions, fork policies and workflow events.",
    },
  ],
  [
    "GitHub MCP server: cut tool count and context with --toolsets (GITHUB_TOOLSETS)",
    {
      environment: "GitHub MCP server · context usage",
      summary:
        "Tool definitions from GitHub consume too much context. Check how toolset selection affects the tools a client sees.",
    },
  ],
  [
    "GitHub MCP server: register single tools with --tools, and read-only mode",
    {
      environment: "GitHub MCP server · permissions",
      summary:
        "A coding agent needs a narrow selection of GitHub operations. Check individual tool registration and read-only behavior.",
    },
  ],
  [
    "GitHub REST API rate limit check",
    {
      environment: "GitHub REST API · quota",
      summary: "Check remaining GitHub API capacity before starting a batch of requests.",
    },
  ],
  [
    "GitHub REST API: conditional requests with etag and 304 Not Modified",
    {
      environment: "GitHub REST API · caching",
      summary:
        "A conditional request returns 304 without a new response body. Check the role of the ETag in that exchange.",
    },
  ],
  [
    "GitHub REST API: pagination with the link header and per_page",
    {
      environment: "GitHub REST API · pagination",
      summary:
        "A list request returns only part of a collection. Check the pagination links and page size controls.",
    },
  ],
  [
    "GitHub REST API: unauthenticated rate limit and x-ratelimit headers",
    {
      environment: "GitHub REST API · unauthenticated requests",
      summary:
        "A client without credentials runs out of quota. Check which rate limit headers describe the remaining allowance.",
    },
  ],
  [
    "GitHub REST API: what to do on a secondary rate limit (403/429 retry playbook)",
    {
      environment: "GitHub REST API · throttling",
      summary:
        "An integration receives 403 or 429 while making repeated requests. Check the signals specific to secondary rate limits and retry timing.",
    },
  ],
  [
    "GitHub over SSH: Permission denied (publickey)",
    {
      environment: "GitHub · SSH authentication",
      summary:
        "SSH reaches GitHub but authentication fails with a public key error. Compare this failure with host verification errors.",
    },
  ],
  [
    "GitHub search API limits: 1,000 results, 30/min, 256 chars, 5 operators, incomplete_results",
    {
      environment: "GitHub REST API · search",
      summary:
        "A search returns fewer items than expected or marks the results incomplete. Check query, result and request limits.",
    },
  ],
  [
    "GitHub search for issues matching an error",
    {
      environment: "GitHub REST API · issues",
      summary:
        "Look for existing issue reports that match an error message before opening a new issue.",
    },
  ],
  [
    "GitHub search for the most-starred repository matching a query",
    {
      environment: "GitHub REST API · repositories",
      summary:
        "Find the repository with the most stars among the results for a specific search query.",
    },
  ],
  [
    "GitHub search with a quota check first (budget-aware search)",
    {
      environment: "GitHub REST API · search",
      summary:
        "Run a repository search that checks the remaining search quota before spending another request.",
    },
  ],
  [
    "GitHub: ERROR: Permission to user/repo denied to other-user",
    {
      environment: "GitHub · Git credentials",
      summary:
        "A push reports a different GitHub username from the one you expected. Check which account the permission error names.",
    },
  ],
  [
    "GitHub: ERROR: Repository not found when cloning or pushing",
    {
      environment: "GitHub · Git remotes",
      summary:
        "A clone or push fails with Repository not found. Compare the target repository and access context.",
    },
  ],
  [
    "GitHub: file size limits (50 MiB warning, 100 MiB blocked) and removing a large file from an unpushed commit",
    {
      environment: "GitHub · Git history",
      summary:
        "A push contains a large file in a local commit. Check GitHub file limits and the scope of cleanup before publishing.",
    },
  ],
  [
    "GitHub: password authentication for Git over HTTPS has been removed",
    {
      environment: "GitHub · Git over HTTPS",
      summary:
        "A Git client prompts for a password and then rejects it. Check which authentication methods are affected by the GitHub change.",
    },
  ],
  [
    "Kubernetes CrashLoopBackOff: restart backoff timing, reset rule and how to diagnose",
    {
      environment: "Kubernetes · pod restarts",
      summary:
        "A container starts, exits and then waits progressively longer to restart. Check the backoff pattern and when it resets.",
    },
  ],
  [
    "Kubernetes ImagePullBackOff: causes, 300s retry cap, and imagePullPolicy defaults",
    {
      environment: "Kubernetes · container images",
      summary:
        "A pod never reaches the running state because its image pull keeps failing. Check retry timing and image pull policy.",
    },
  ],
  [
    "Kubernetes OOMKilled (exit code 137): memory limit kills vs evictions, and the fix",
    {
      environment: "Kubernetes · pod memory",
      summary:
        "A container exits with code 137. Compare the evidence for a memory limit kill with the signs of a pod eviction.",
    },
  ],
  [
    "MCP Streamable HTTP: 404 Session not found after a restart",
    {
      environment: "MCP · Streamable HTTP",
      summary:
        "An MCP client keeps sending a session ID after the server restarts. This record covers the 404 response and session recovery.",
    },
  ],
  [
    "MCP Streamable HTTP: 406 Not Acceptable on POST (Accept header)",
    {
      environment: "MCP · Streamable HTTP",
      summary:
        "The server rejects a POST before the tool runs. Check whether the response points to HTTP content negotiation.",
    },
  ],
  [
    "Node.js: EADDRINUSE (address already in use) when starting a server",
    {
      environment: "Node.js · server startup",
      summary:
        "A server fails to bind a listening address during startup. Match the port conflict to the Node.js error.",
    },
  ],
  [
    "Node.js: ECONNREFUSED (connection refused)",
    {
      environment: "Node.js · TCP connections",
      summary:
        "A connection attempt is refused before the application receives a response. Check which part of the connection failed.",
    },
  ],
  [
    "Node.js: ECONNRESET (connection reset by peer)",
    {
      environment: "Node.js · TCP connections",
      summary:
        "A connection closes abruptly during a request. Compare the reset error with a failure to establish a connection.",
    },
  ],
  [
    "Node.js: EMFILE (too many open files)",
    {
      environment: "Node.js · file descriptors",
      summary:
        "A process under load stops opening files and reports EMFILE. Check which resource limit the error describes.",
    },
  ],
  [
    "Node.js: ENOTFOUND (DNS lookup failed)",
    {
      environment: "Node.js · DNS",
      summary:
        "A request fails while resolving the hostname. Identify how Node.js reports the lookup failure.",
    },
  ],
  [
    "Node.js: ERR_MODULE_NOT_FOUND, often a missing file extension in an ES module import",
    {
      environment: "Node.js · ESM imports",
      summary:
        "Node cannot resolve an ES module that exists on disk. Check relative import paths and file extensions.",
    },
  ],
  [
    "Node.js: ERR_PACKAGE_PATH_NOT_EXPORTED (subpath not exported)",
    {
      environment: "Node.js · package exports",
      summary:
        "A dependency is installed but importing a subpath fails. Check the relationship between the import and the package’s public exports.",
    },
  ],
  [
    "Node.js: ERR_REQUIRE_ASYNC_MODULE, require() of an ES module with top-level await",
    {
      environment: "Node.js · ESM and CommonJS",
      summary:
        "A CommonJS caller loads an ES module whose dependency graph uses top-level await. Check the resulting async module error.",
    },
  ],
  [
    "Node.js: ERR_REQUIRE_ESM is deprecated; require() loads synchronous ES modules",
    {
      environment: "Node.js · module compatibility",
      summary:
        "A dependency upgrade changes whether require can load an ES module. Check the limits of synchronous interoperability.",
    },
  ],
  [
    "Node.js: ERR_UNSUPPORTED_DIR_IMPORT when importing a directory",
    {
      environment: "Node.js · ESM imports",
      summary:
        "An import points to a directory and fails under ES modules. Check how Node resolves directory paths.",
    },
  ],
  [
    "PyPI JSON API latest version lookup (requests)",
    {
      environment: "Python · PyPI",
      summary:
        "Look up the latest published version of the requests package using the PyPI JSON API.",
    },
  ],
  [
    "PyPI JSON API: project and release metadata",
    {
      environment: "Python · PyPI JSON API",
      summary:
        "Check which metadata belongs to a project and which belongs to a specific package release.",
    },
  ],
  [
    "Pydantic v2: BaseSettings has moved to the pydantic-settings package",
    {
      environment: "Python · Pydantic v2",
      summary:
        "A settings import fails after upgrading Pydantic. Identify the migration that affects BaseSettings and configuration loading.",
    },
  ],
  [
    "SSH to GitHub: Host key verification failed",
    {
      environment: "GitHub · SSH",
      summary:
        "An SSH connection stops at host verification before Git can access the repository. Match the host key error to this case.",
    },
  ],
  [
    "TypeScript module errors TS2307, TS2792, TS2834/TS2835, TS1479, TS1484, TS1286, TS5110: exact messages",
    {
      environment: "TypeScript compiler",
      summary:
        "Match a module diagnostic from the compiler log to its exact message, including errors about resolution and module syntax.",
    },
  ],
  [
    "TypeScript module format detection: when an import compiles to require (ESM vs CommonJS)",
    {
      environment: "TypeScript · Node.js",
      summary:
        "An import in TypeScript becomes a CommonJS call in the emitted file. Check how the compiler chose the module format.",
    },
  ],
  [
    "TypeScript nodenext vs bundler: .js extensions, directory imports, and which to choose",
    {
      environment: "TypeScript · Node.js · bundlers",
      summary:
        "An import works in a bundled build but fails under Node.js. Compare resolution rules for extensions and directories.",
    },
  ],
  [
    "httpbin GET /brotli decompression diagnostic",
    {
      environment: "HTTP compression · Brotli",
      summary: "Check whether the client can read a Brotli-compressed response from httpbin.",
    },
  ],
  [
    "httpbin GET /deflate decompression diagnostic",
    {
      environment: "HTTP compression · deflate",
      summary: "Test how the client handles a response with deflate content encoding.",
    },
  ],
  [
    "httpbin GET /delay/2 timeout diagnostic",
    {
      environment: "HTTP timeouts · httpbin",
      summary: "Exercise the client’s timeout handling against a response delayed by two seconds.",
    },
  ],
  [
    "httpbin GET /delay/{seconds} response contract",
    {
      environment: "HTTP timeouts · httpbin",
      summary: "Check the response contract for a request with a configurable server-side delay.",
    },
  ],
  [
    "httpbin GET /get diagnostic",
    {
      environment: "HTTP GET · httpbin",
      summary:
        "Run a reusable GET check to verify that a client can reach httpbin and interpret the returned request data.",
    },
  ],
  [
    "httpbin GET /get response contract",
    {
      environment: "HTTP GET · httpbin",
      summary:
        "Check the expected structure of an echoed GET request before writing assertions for an HTTP client.",
    },
  ],
  [
    "httpbin GET /gzip decompression diagnostic",
    {
      environment: "HTTP compression · gzip",
      summary:
        "Check whether the HTTP client decompresses a gzip response before handing it to the application.",
    },
  ],
  [
    "httpbin GET /headers User-Agent check",
    {
      environment: "HTTP client · httpbin",
      summary:
        "Compare the User-Agent sent by your HTTP client with the value received by an external server.",
    },
  ],
  [
    "httpbin GET /ip public egress IP lookup",
    {
      environment: "HTTP client · httpbin",
      summary:
        "Check which public IP address an external service sees when the request leaves your network.",
    },
  ],
  [
    "httpbin GET /redirect/2 redirect-following diagnostic",
    {
      environment: "HTTP redirects · httpbin",
      summary:
        "Check whether an HTTP client follows two consecutive redirects and reaches the final response.",
    },
  ],
  [
    "httpbin GET /response-headers echo diagnostic",
    {
      environment: "HTTP headers · httpbin",
      summary:
        "Test whether the response headers requested from httpbin reach the HTTP client as expected.",
    },
  ],
  [
    "httpbin GET /response-headers response contract",
    {
      environment: "HTTP headers · httpbin",
      summary:
        "Check the expected response when requesting custom headers through the response-headers endpoint.",
    },
  ],
  [
    "httpbin GET /status/{codes} response contract",
    {
      environment: "HTTP status codes · httpbin",
      summary:
        "Check the expected response for a status-code test before using it to exercise error handling.",
    },
  ],
  [
    "httpbin POST /post response contract",
    {
      environment: "HTTP POST · httpbin",
      summary: "Compare a submitted POST request with the echo response that httpbin returns.",
    },
  ],
  [
    "httpbin redirect endpoints: /redirect/{n} and /redirect-to",
    {
      environment: "HTTP redirects · httpbin",
      summary:
        "Compare a redirect chain with a redirect to a specified destination when testing HTTP behavior.",
    },
  ],
  [
    "npm ci on Linux: Cannot find module @rollup/rollup-linux-x64-gnu",
    {
      environment: "npm ci · Rollup · Linux x64",
      summary:
        "A clean Linux build fails to load the native Rollup package even though the build works locally. Check whether the install and lockfile symptoms match.",
    },
  ],
  [
    "pip: ResolutionImpossible, conflicting dependencies",
    {
      environment: "Python · pip dependency resolver",
      summary:
        "Installation fails because package requirements conflict. Match the resolver’s diagnostic to incompatible dependency constraints.",
    },
  ],
  [
    "pip: error: externally-managed-environment (PEP 668)",
    {
      environment: "Python · pip · PEP 668",
      summary:
        "A Python installation refuses package changes with an externally managed environment error. Check when the packaging policy applies.",
    },
  ],
  [
    "pnpm ERR_PNPM_OUTDATED_LOCKFILE: frozen install in CI",
    {
      environment: "pnpm · continuous integration",
      summary:
        "A frozen install fails in CI after a manifest change. Compare the lockfile error with the state of the workspace.",
    },
  ],
]);

export function previewFor(record: BoardRecord) {
  return (
    record.publicPreview ??
    previews.get(record.title) ?? {
      environment: record.topic,
      summary:
        record.family === "execution"
          ? "Retrieve a declarative HTTP recipe with its inputs, expected outputs and checks to run in your own client."
          : "Retrieve a reviewed software reference with source evidence for this version.",
    }
  );
}
