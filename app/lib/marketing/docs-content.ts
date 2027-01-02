// The docs guides behind /docs/:slug. Every sentence must be true of the engine as built; figures come from
// its constants, not retyped.
import type { DocWidgetName } from "~/components/docs/doc-widgets";
import { PLATFORM_GUIDE } from "~/lib/marketing/docs-platform";
import { AUDIT_GUIDE } from "~/lib/marketing/docs-audit";
import { RECOVERY_GUIDE } from "~/lib/marketing/docs-recovery";
import { DISPUTES_GUIDE } from "~/lib/marketing/docs-disputes";
import { INTEGRATIONS_GUIDE } from "~/lib/marketing/docs-integrations";
import { IN_REVIEW_GUIDES, TOOL_GUIDES } from "~/lib/marketing/docs-tools";
import { INTELLIGENCE_GUIDE } from "~/lib/marketing/docs-intelligence";

// The block vocabulary. A plain string is a paragraph; anything richer is a tagged object.

export type DocInline =
  | string
  | { code: string }
  | { strong: string }
  | { mono: string }
  | { link: string; to: string };

export type DocRich = string | DocInline[];

export type DocBlock =
  | string
  | { kind: "p"; body: DocInline[] }
  | { kind: "h3"; text: string; id?: string }
  | { kind: "note"; body: DocRich }
  | { kind: "tip"; body: DocRich }
  | { kind: "steps"; items: DocRich[] }
  | { kind: "list"; items: DocRich[] }
  | { kind: "table"; label: string; columns: string[]; rows: DocRich[][] }
  | { kind: "picture"; src: string; alt: string; width: number; height: number }
  | { kind: "widget"; name: DocWidgetName };

export interface DocGuide {
  slug: string;
  title: string;
  /** The line under the title on the docs index. */
  description: string;
  /** The search snippet. */
  metaDescription: string;
  /** The page's h1. */
  heading: string;
  /** For TechArticle JSON-LD. No `dateModified`: nothing tracks per-guide revisions. */
  datePublished: string;
  sections: { heading: string; body: DocBlock[] }[];
}

const DOCS_FIRST_PUBLISHED = "2026-07-19";

export const DOC_GUIDES: DocGuide[] = [
  PLATFORM_GUIDE,
  AUDIT_GUIDE,
  RECOVERY_GUIDE,
  DISPUTES_GUIDE,
  INTELLIGENCE_GUIDE,
]
  .map((g) => ({ ...g, datePublished: DOCS_FIRST_PUBLISHED }))
  .concat([INTEGRATIONS_GUIDE, ...TOOL_GUIDES].map((g) => ({ ...g, datePublished: "2026-12-29" })));

export function getDocGuide(slug: string): DocGuide | undefined {
  const inReview = IN_REVIEW_GUIDES.map((g) => ({ ...g, datePublished: "2026-12-31" }));
  return [...DOC_GUIDES, ...inReview].find((g) => g.slug === slug);
}
