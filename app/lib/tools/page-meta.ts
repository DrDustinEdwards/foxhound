import type { HeadImage } from "@drdustinedwards/site-helpers/head";

import { pageMeta } from "~/lib/seo/meta";
import { organizationJsonLd, webApplicationJsonLd } from "~/lib/seo/jsonld";

/** WebApplication node with no rating. */
export function toolPageMeta(
  loaderData: { siteUrl: string } | undefined,
  page: { title: string; description: string; path: string; image?: HeadImage },
) {
  return pageMeta(loaderData, page, (url) => [
    organizationJsonLd(url),
    webApplicationJsonLd(url, { name: page.title, description: page.description, path: page.path }),
  ]);
}
