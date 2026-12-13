import { pageMeta } from "~/lib/seo/meta";
import { organizationJsonLd, webApplicationJsonLd } from "~/lib/seo/jsonld";

/** Head tags for one free tool: the page title, and a WebApplication node with no rating. */
export function toolPageMeta(
  loaderData: { siteUrl: string } | undefined,
  page: { title: string; description: string; path: string },
) {
  return pageMeta(loaderData, page, (url) => [
    organizationJsonLd(url),
    webApplicationJsonLd(url, { name: page.title, description: page.description, path: page.path }),
  ]);
}
