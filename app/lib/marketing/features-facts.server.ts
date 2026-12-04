import type { FeatureFacts } from "~/lib/marketing/features-content";

// The /features count only the server can read. It is imported dynamically (as workers/app.ts does) so the MCP graph stays off every
// other page's render; the import is cached per isolate.
export async function readFeatureFacts(): Promise<FeatureFacts> {
  const { MERCHANT_TOOL_NAMES } = await import("~/lib/mcp/tools.server");
  return { merchantMcpToolCount: MERCHANT_TOOL_NAMES.length };
}
