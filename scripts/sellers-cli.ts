import { sellers, SellerError } from "./sellers";

try {
  console.log(await sellers(process.argv[2], ".wrangler/sellers", fetch));
} catch (error) {
  // Never print third-party responses, local file contents or request details.
  console.error(
    error instanceof SellerError
      ? error.message
      : "Seller setup stopped. Check connectivity and private files in .wrangler/sellers. Do not share their contents.",
  );
  process.exitCode = 1;
}
