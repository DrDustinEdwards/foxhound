// The public free tools: one index and three generators, plus the search on the existing decline-code library.
// Paths here are the ones the nav, footer, sitemap, and blog cross-links share.

export const TOOLS_INDEX_PATH = "/tools";

export const TOOLS_INDEX_TITLE = "Free Stripe tools";

export const TOOLS_INDEX_DESCRIPTION =
  "Free Stripe tools for failed payments and disputes: a statement descriptor checker, a chargeback rebuttal letter, a dunning email sequence, and a decline code search. No signup.";

export interface ToolPage {
  path: string;
  /** Plain searchable title, also the document title. */
  title: string;
  /** Short footer label. */
  footerLabel: string;
  /** One sentence on the index card. */
  summary: string;
  /** Meta description. The decline-code page keeps the description it already has. */
  description: string;
  /** Blog post that should link here, when that post is published. */
  postSlug?: string;
  /** Sentence after the tool link on that post. */
  postBlurb?: string;
  /** A new page. The decline-code search lives on the page the sitemap already lists. */
  sitemap: boolean;
}

export const TOOL_PAGES: readonly ToolPage[] = [
  {
    path: "/tools/statement-descriptor",
    title: "Stripe Statement Descriptor Checker",
    footerLabel: "Statement descriptor",
    summary:
      "Check a billing descriptor, a shortened prefix, and a dynamic suffix against Stripe's rules, and preview the statement line.",
    description:
      "Check a Stripe statement descriptor, prefix, and suffix against length, character, and recognizability rules, and preview the card statement line.",
    postSlug: "stripe-billing-descriptor",
    postBlurb:
      "Check a descriptor against Stripe's length, character, and prefix rules before you save it.",
    sitemap: true,
  },
  {
    path: "/tools/rebuttal-letter",
    title: "Chargeback Rebuttal Letter Generator",
    footerLabel: "Rebuttal letter",
    summary:
      "Pick a Stripe dispute reason, fill in a few fields, and copy a letter plus the evidence fields to submit.",
    description:
      "Write a chargeback rebuttal letter for a Stripe dispute reason. Fill in a few fields, copy the letter, and see which evidence fields to submit. No account.",
    postSlug: "chargeback-rebuttal-letter",
    postBlurb:
      "Fill in a dispute reason and copy a rebuttal letter, plus the Stripe evidence fields that go with it.",
    sitemap: true,
  },
  {
    path: "/tools/dunning-emails",
    title: "Dunning Email Sequence Generator",
    footerLabel: "Dunning emails",
    summary:
      "Pick your company name, a tone, and a decline category, then copy a short email sequence.",
    description:
      "Build a short dunning email sequence for a Stripe decline category. Choose a company name and a tone, then copy the emails. No account.",
    postSlug: "dunning-email-sequence",
    postBlurb:
      "Build a short dunning sequence for the same decline categories Foxhound uses, and copy the emails.",
    sitemap: true,
  },
  {
    path: "/decline-codes",
    title: "Stripe Decline Code Search",
    footerLabel: "Decline code search",
    summary:
      "Type a code or a phrase. Underscores and hyphens both find the same decline code page.",
    description:
      "Search Stripe decline codes by the code or by words. Underscores and hyphens both match.",
    sitemap: false,
  },
];

export function toolForPost(slug: string): ToolPage | undefined {
  return TOOL_PAGES.find((tool) => tool.postSlug === slug);
}

export function requireTool(path: string): ToolPage {
  const tool = TOOL_PAGES.find((item) => item.path === path);
  if (!tool) throw new Error(`unknown tool path ${path}`);
  return tool;
}

export function toolSitemapPaths(): string[] {
  return [TOOLS_INDEX_PATH, ...TOOL_PAGES.filter((tool) => tool.sitemap).map((tool) => tool.path)];
}
