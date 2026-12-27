import { HEALTH_SCORE_AT_RISK_THRESHOLD } from "~/lib/constants";
import { WATCH_CEILING } from "~/lib/intelligence/health-band";
import { automationSection } from "~/lib/marketing/features-automation";
import { intelligenceSection } from "~/lib/marketing/features-intelligence";
import { emailSection } from "~/lib/marketing/features-email";
import { visibilitySection } from "~/lib/marketing/features-visibility";
import { controlSection } from "~/lib/marketing/features-control";
import { integrationSection } from "~/lib/marketing/features-integration";
import { securitySection } from "~/lib/marketing/features-security";
import { platformSection } from "~/lib/marketing/features-platform";
import { featureCadence } from "~/lib/marketing/features-cadence";

// /features content: only what Foxhound ships, in its own words. Every number is read from the engine, never
// typed. The one server-only count (MCP tools) comes in from the loader as FeatureFacts.
const FEATURE_PRODUCTS = ["Platform", "Audit", "Recovery", "Disputes", "Intelligence"] as const;
type FeatureProduct = (typeof FEATURE_PRODUCTS)[number];

export const FEATURE_FILTERS = ["All", ...FEATURE_PRODUCTS] as const;
export type FeatureFilterValue = (typeof FEATURE_FILTERS)[number];

export interface Feature {
  name: string;
  description: string;
  product: FeatureProduct;
  /** Listed on /admin/features only. */
  internal?: true;
}

export interface FeatureSection {
  id: string;
  label: string;
  title: string;
  features: Feature[];
}

export interface FeatureFacts {
  merchantMcpToolCount: number;
}

export const FEATURES_META_DESCRIPTION =
  "Features across automation, intelligence, email, visibility, control, integration, and security. Built for businesses that take payments on Stripe.";

/** Each default example is kept while it lands in its band, else becomes the midpoint, so no badge shows a score
 *  in the wrong band. */
export function healthBandExampleScores(): [number, number, number] {
  const bands: [number, number, number][] = [
    [20, 0, HEALTH_SCORE_AT_RISK_THRESHOLD - 1],
    [50, HEALTH_SCORE_AT_RISK_THRESHOLD, WATCH_CEILING - 1],
    [82, WATCH_CEILING, 100],
  ];
  const [a, b, c] = bands.map(([example, lo, hi]) =>
    example >= lo && example <= hi ? example : Math.floor((lo + hi) / 2),
  );
  return [a, b, c];
}

export function healthBandSentence(): string {
  return `Red is below ${HEALTH_SCORE_AT_RISK_THRESHOLD}. Orange is ${HEALTH_SCORE_AT_RISK_THRESHOLD} to ${WATCH_CEILING - 1}. Green is ${WATCH_CEILING} or above.`;
}

/** For /admin/features; /features shows publicSections. */
export function featureSections(facts: FeatureFacts): FeatureSection[] {
  const c = featureCadence();
  return [
    automationSection(c),
    intelligenceSection(c),
    emailSection(c),
    visibilitySection(c),
    controlSection(),
    integrationSection(facts),
    securitySection(),
    platformSection(),
  ];
}

export function publicSections(facts: FeatureFacts): FeatureSection[] {
  return featureSections(facts)
    .map((s) => ({ ...s, features: s.features.filter((f) => !f.internal) }))
    .filter((s) => s.features.length > 0);
}
