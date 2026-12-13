import { speakableWebPageJsonLd } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";

/** A product spoke's head, at /product/<title in lower case>: its tags plus the speakable selectors product-sections-cap.tsx puts on the sections. */
export function productMeta(
  loaderData: { siteUrl: string } | undefined,
  title: string,
  description: string,
) {
  const path = `/product/${title.toLowerCase()}`;
  return pageMeta(loaderData, { title, description, path }, (url) => [
    speakableWebPageJsonLd(url, {
      path,
      selectors: [".speakable-hero", ".speakable-description", ".speakable-features"],
    }),
  ]);
}
