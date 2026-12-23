import { OWN_DOMAIN_SENDING_OPEN } from "~/lib/constants";
import { AUDIT_GRANT_MINUTES } from "~/lib/marketing/audit-access";
import type { FeatureSection, FeatureFacts } from "~/lib/marketing/features-content";

export function integrationSection(facts: FeatureFacts): FeatureSection {
  return {
    id: "integration",
    label: "Integration",
    title: "Integration",
    intro:
      "How Foxhound connects to your existing stack. The free audit only reads. Never changes your prices, products, or plans.",
    features: [
      {
        name: "Stripe App install",
        description: `Install the Foxhound Stripe App from the Stripe App Marketplace, or connect at /connect. It asks for the read and write permissions Stripe lists on its install page. The free audit uses a short read and write grant of its own, because Stripe no longer offers read-only to platforms. It only reads, and disconnects itself after ${AUDIT_GRANT_MINUTES} minutes.`,
        product: "Platform",
      },
      {
        name: "Multi-account support",
        description:
          "One person can belong to several accounts, each with its own Stripe connection. Switch between accounts from the header.",
        product: "Platform",
      },
      {
        name: "Stripe webhook processing",
        description:
          "Handles failed and paid invoices, failed, succeeded and canceled one-time payments (payment_intent.payment_failed, payment_intent.succeeded and payment_intent.canceled), subscription cancellations, refunds, disputes, early fraud warnings, and card updates Stripe makes automatically.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Email delivery",
        description: `Email goes out through Cloudflare Email Service${OWN_DOMAIN_SENDING_OPEN ? ", or through Amazon SES for a merchant sending from its own verified domain" : ""}, behind one send module. Bounces and spam complaints go straight onto the suppression list.`,
        product: "Platform",
        internal: true,
      },
      {
        name: "MCP Merchant connector",
        description: `An MCP endpoint at /mcp with ${facts.merchantMcpToolCount} tools across Recovery, Disputes, Intelligence, and Audit, authorized by an API key scoped to one account.`,
        product: "Platform",
      },
      {
        name: "API keys",
        description:
          "SHA-256 hashed API keys, shown once and revocable. Manage from Settings, API keys.",
        product: "Platform",
      },
      {
        name: "Anthropic API",
        description:
          "Claude Sonnet writes recovery emails and dispute evidence. Claude Haiku writes audit summaries.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Cloudflare D1",
        description:
          "The database, reached through Workers bindings. Every query for your data is scoped to your account.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Cloudflare Workers",
        description: "One Worker serves the site, the app, the crons, and the email queue.",
        product: "Platform",
        internal: true,
      },
    ],
  };
}
