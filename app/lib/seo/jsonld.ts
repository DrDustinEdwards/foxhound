import {
  article,
  itemList,
  organization,
  softwareApplication,
  thing,
  website,
} from "@drdustinedwards/site-helpers/schema";

import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import { SOCIAL_LINKS, STRIPE_APP_LISTING_URL, SUPPORT_EMAIL } from "~/lib/constants";

// Absolute URLs derive from siteUrl(env), never a hardcoded domain.
/** For code with no Env, and siteUrl's fallback. */
export const SITE_ORIGIN = "https://foxhoundapp.com";

export function siteUrl(env: Env): string {
  return env.BETTER_AUTH_URL || SITE_ORIGIN;
}

// Foxing LLC, a Texas company, operates Foxhound as an assumed name.
export const GOVERNING_LAW_JURISDICTION = "Texas";
export const LEGAL_NAME = "Foxing LLC";

export function organizationJsonLd(url: string) {
  return organization({
    id: `${url}/#organization`,
    name: "Foxhound",
    url,
    logo: `${url}/favicon.svg`,
    description:
      "Pay-on-lift recovery, review-and-sign disputes, and free MRR intelligence for Stripe merchants.",
    email: SUPPORT_EMAIL,
    sameAs: [STRIPE_APP_LISTING_URL, ...SOCIAL_LINKS.map((link) => link.to)],
    knowsAbout: [
      "Failed payment recovery",
      "Stripe dunning",
      "Subscription revenue recovery",
      "Chargeback disputes",
      "Payment decline codes",
      "Involuntary churn",
      "SaaS revenue operations",
    ],
  });
}

export function softwareApplicationJsonLd(url: string) {
  return softwareApplication({
    id: `${url}/#software`,
    name: "Foxhound",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url,
    description: `Recover failed Stripe subscription, invoice and one-time payments with silent retries and AI-drafted email sequences. ${RECOVERY_FEE_PERCENT}% of Foxhound-attributed recoveries only, nothing Stripe would have recovered anyway.`,
    publisher: { "@id": `${url}/#organization` },
    // No `offers`, deliberately: the fee is a percentage, and a price of "0" would say there is none.
  });
}

/** On Prelum's WebPage node by `@id`, so the page stays one node. */
export function speakableWebPageJsonLd(url: string, opts: { path: string; selectors: string[] }) {
  return thing("WebPage", {
    "@id": `${url}${opts.path}#webpage`,
    url: `${url}${opts.path}`,
    speakable: {
      "@type": "SpeakableSpecification",
      cssSelector: opts.selectors,
    },
  });
}

/** As the page prints them. */
export function faqPageJsonLd(
  url: string,
  path: string,
  faqs: { question: string; answer: string }[],
) {
  return thing("FAQPage", {
    "@id": `${url}${path}#faq`,
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: { "@type": "Answer", text: faq.answer },
    })),
  });
}

// No SearchAction, deliberately: the site has no search.
export function websiteJsonLd(url: string) {
  return website({
    origin: url,
    name: "Foxhound",
    description:
      "Recover failed Stripe payments without billing merchants for what Stripe would have gotten anyway.",
    publisher: { "@id": `${url}/#organization` },
  });
}

// A "Foxhound" byline resolves to the Organization by @id (a company, not a Person); any other author is a Person.
export function blogPostJsonLd(
  url: string,
  opts: {
    headline: string;
    description: string;
    path: string;
    imageUrl: string;
    /** Article crops, absolute, written in place of imageUrl when present. */
    images?: Array<{ url: string; width: number; height: number }>;
    datePublished: string | null;
    dateModified: string;
    authorName: string;
  },
) {
  const normalizedAuthor = opts.authorName.trim().toLowerCase();
  const author =
    normalizedAuthor === "foxhound"
      ? { "@id": `${url}/#organization` }
      : { "@type": "Person", name: opts.authorName };
  return article({
    type: "BlogPosting",
    url: `${url}${opts.path}`,
    headline: opts.headline,
    description: opts.description,
    image: opts.images?.length ? opts.images : opts.imageUrl,
    published: opts.datePublished,
    modified: opts.dateModified,
    author,
    publisher: { "@id": `${url}/#organization` },
  });
}

/** NO AUTHOR AND NO dateModified. */
export function techArticleJsonLd(
  url: string,
  opts: {
    headline: string;
    description: string;
    path: string;
    datePublished: string;
  },
) {
  return thing("TechArticle", {
    headline: opts.headline,
    description: opts.description,
    url: `${url}${opts.path}`,
    datePublished: opts.datePublished,
    inLanguage: "en",
    isPartOf: { "@type": "WebSite", "@id": `${url}/#website` },
    publisher: { "@id": `${url}/#organization` },
  });
}

/** No rating or review: the page collects neither. */
export function webApplicationJsonLd(
  url: string,
  opts: { name: string; description: string; path: string },
) {
  return thing("WebApplication", {
    "@id": `${url}${opts.path}#app`,
    name: opts.name,
    url: `${url}${opts.path}`,
    description: opts.description,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    publisher: { "@id": `${url}/#organization` },
  });
}

/** In the order the page renders them. */
export function toolsItemListJsonLd(
  url: string,
  tools: { name: string; description: string; path: string }[],
) {
  return itemList(url, "Free Stripe tools", tools);
}

/** With descriptions, so a crawler on the hub gets the whole set. */
export function docsItemListJsonLd(
  url: string,
  guides: { title: string; description: string; slug: string }[],
) {
  return itemList(
    url,
    "Foxhound documentation",
    guides.map((guide) => ({
      name: guide.title,
      description: guide.description,
      path: `/docs/${guide.slug}`,
    })),
  );
}
