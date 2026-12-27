import type { FeatureFacts } from "~/lib/marketing/features-content";

// Imported dynamically so the MCP graph stays off every other page's render.
export async function readFeatureFacts(): Promise<FeatureFacts> {
  const { MERCHANT_TOOL_NAMES } = await import("~/lib/mcp/tools.server");
  return { merchantMcpToolCount: MERCHANT_TOOL_NAMES.length };
}
