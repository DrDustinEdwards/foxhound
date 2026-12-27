import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
  // Integrity-Policy needs an import map with each chunk's integrity.
  subResourceIntegrity: true,
} satisfies Config;
