import type { FeatureSection } from "~/lib/marketing/features-content";

export function platformSection(): FeatureSection {
  return {
    id: "platform-infra",
    label: "Platform",
    title: "Platform",
    features: [
      {
        name: "Cross-product integration points",
        description:
          "Recovery history grounds dispute evidence. Dispute history and recovery engagement feed the Intelligence health score.",
        product: "Platform",
        internal: true,
      },
    ],
  };
}
