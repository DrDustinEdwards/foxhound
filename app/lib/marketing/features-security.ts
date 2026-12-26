import { AUDIT_GRANT_MINUTES } from "~/lib/marketing/audit-access";
import type { FeatureSection } from "~/lib/marketing/features-content";

export function securitySection(): FeatureSection {
  return {
    id: "security",
    label: "Security and Compliance",
    title: "Security and Compliance",
    features: [
      {
        name: "Narrow Stripe Scope",
        description: `The Foxhound Stripe App asks for read and write permissions. A retry of a failed invoice is a write. The Security page lists every write. The free audit only reads. It disconnects itself after ${AUDIT_GRANT_MINUTES} minutes.`,
        product: "Platform",
      },
      {
        name: "Tenant Isolation",
        description:
          "D1 has no row-level security, so every query helper takes the account as a required first argument. No query for your data can reach another account's.",
        product: "Platform",
        internal: true,
      },
      {
        name: "AES-256-GCM Encryption",
        description:
          "All stored Stripe access tokens encrypted at rest. Decrypted only in memory when used.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Stripe Webhook Verification",
        description:
          "All incoming Stripe webhooks verified with constructEventAsync signature verification. Stripe's default replay window enforced.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Admin Double-Gate",
        description:
          "Admin needs Cloudflare Access and an address on the admin list. The admin connector asks the admin API again on every call.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Rate Limiting",
        description: "Durable Object rate limiting on the audit, sign-in, and the MCP endpoint.",
        product: "Platform",
        internal: true,
      },
      {
        name: "CAN-SPAM Compliance",
        description:
          "Every commercial email carries List-Unsubscribe headers, a signed unsubscribe link, and a physical address. Opt-outs are honored per business. A send without an address is refused.",
        product: "Platform",
      },
      {
        name: "Accessibility",
        description:
          "Foxhound is built to be accessible and is tested with screen-reader and keyboard tools. Tell us if something does not work for you and we will fix it. Reduced motion, higher contrast, and forced colors are supported.",
        product: "Platform",
      },
      {
        name: "CVD Accessibility",
        description: "Status is never color alone: every status badge carries its word.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Disposable Email Blocklist",
        description: "Disposable email domains blocked at signup.",
        product: "Platform",
        internal: true,
      },
    ],
  };
}
