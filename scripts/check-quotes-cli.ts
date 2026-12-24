import { checkQuotes } from "./check-quotes";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--baseline")) {
  console.error("Usage: npm run quote:check [-- --baseline]");
  process.exitCode = 1;
} else {
  try {
    console.log(await checkQuotes(fetch, args[0] === "--baseline"));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Quote check failed.");
    process.exitCode = 1;
  }
}
