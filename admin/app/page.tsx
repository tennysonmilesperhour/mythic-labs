// The home page is Today. Route segment config must be a literal in each file
// (Next.js 16 rejects a re-exported `dynamic`), so only the page is re-exported.
export { default } from "./today/page";
export const dynamic = "force-dynamic";
