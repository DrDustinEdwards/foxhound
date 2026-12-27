import { cardText, shareCardResponse, titleFontSize } from "@dustinedwards/site-runtime/share-card";
import { drawShareCard } from "@dustinedwards/site-runtime/share-card-draw";

// The renderer takes raw font bytes, so the static per-weight TTFs are .bin Worker data modules (scripts/build-og-fonts.py).
import dmMono500 from "~/assets/fonts/dm-mono-500.bin";
import dmSans400 from "~/assets/fonts/dm-sans-400.bin";
import dmSans500 from "~/assets/fonts/dm-sans-500.bin";
import dmSans600 from "~/assets/fonts/dm-sans-600.bin";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { siteUrl } from "~/lib/seo/jsonld";

import type { Route } from "./+types/og";

// Open Graph images. `og/:params` carries the card type in the path; `og` alone takes `?type=`, so older /og URLs keep working.
// Colors are hex because the renderer never sees the app's CSS. They copy the dark theme's tokens: change both in the same commit.
const COLOR_BG = "#111210";
const COLOR_WORDMARK = "#f5f5f3";
// --chrome-text, the value for text on the dark band; the wordmark keeps --wordmark.
const COLOR_TEXT = "#f0ede8";
const COLOR_BRAND = "#f0b429";
const COLOR_TEXT_SECONDARY = "#a8a49e";
const COLOR_TEXT_TERTIARY = "#928d87";
const COLOR_ON_BRAND = "#0d0e0c";
const FONT = "DM Mono";
const FONT_SANS = "DM Sans";

// Renderer constraints: no <span>, every <div> has an explicit display:flex, no `gap`.
function wordmarkHtml(): string {
  return `<div style="display:flex;align-items:center;margin-bottom:24px;">
    <div style="display:flex;font-family:'${FONT}';font-size:80px;font-weight:500;color:${COLOR_WORDMARK};">fo</div>
    <div style="display:flex;font-family:'${FONT}';font-size:80px;font-weight:500;color:${COLOR_BRAND};">x</div>
    <div style="display:flex;font-family:'${FONT}';font-size:80px;font-weight:500;color:${COLOR_WORDMARK};">hound</div>
  </div>`;
}

function defaultCardHtml(): string {
  return `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;width:1200px;height:630px;background-color:${COLOR_BG};font-family:'${FONT_SANS}';">
    ${wordmarkHtml()}
    <div style="display:flex;font-size:28px;color:${COLOR_TEXT_SECONDARY};letter-spacing:-0.01em;margin-bottom:24px;">Recover failed Stripe payments without overbilling for it.</div>
    <div style="display:flex;margin-top:8px;font-size:18px;font-weight:500;color:${COLOR_BRAND};">Pay only on Foxhound-attributed recoveries</div>
  </div>`;
}

const BLOG_TITLE_SIZES = [
  { maxChars: 50, fontSize: 56 },
  { maxChars: Infinity, fontSize: 48 },
];
function blogCardHtml(title: string, description: string, host: string): string {
  const safeTitle = cardText(title);
  const safeDescription = cardText(description);
  const fontSize = titleFontSize(title, BLOG_TITLE_SIZES);
  const descriptionHtml = safeDescription
    ? `\n      <div style="display:flex;font-size:22px;color:${COLOR_TEXT_SECONDARY};line-height:1.5;max-width:800px;">${safeDescription}</div>`
    : "";
  return `<div style="display:flex;flex-direction:column;justify-content:space-between;width:1200px;height:630px;background-color:${COLOR_BG};padding:72px 80px;font-family:'${FONT_SANS}';">
    <div style="display:flex;align-items:center;">
      <div style="display:flex;width:10px;height:10px;border-radius:50%;background-color:${COLOR_BRAND};margin-right:12px;"></div>
      <div style="display:flex;font-size:18px;font-weight:500;color:${COLOR_BRAND};letter-spacing:-0.02em;">Foxhound Blog</div>
    </div>
    <div style="display:flex;flex-direction:column;">
      <div style="display:flex;font-size:${fontSize}px;font-weight:600;line-height:1.15;letter-spacing:-0.03em;color:${COLOR_TEXT};max-width:900px;${safeDescription ? "margin-bottom:24px;" : ""}">${safeTitle}</div>${descriptionHtml}
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;">
      <div style="display:flex;font-size:18px;color:${COLOR_TEXT_TERTIARY};">${cardText(host)}</div>
      <div style="display:flex;background-color:${COLOR_BRAND};color:${COLOR_ON_BRAND};font-size:14px;font-weight:600;padding:8px 20px;border-radius:8px;letter-spacing:0.04em;">FOXHOUND</div>
    </div>
  </div>`;
}

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = new URL(request.url);
  // Any type but "blog" is the default card.
  const requested = params.params ?? url.searchParams.get("type");
  const type = requested === "blog" ? "blog" : "default";
  const title = url.searchParams.get("title") ?? "Foxhound";
  const description = url.searchParams.get("description") ?? "";
  const host = new URL(siteUrl(env)).host;

  const html = type === "blog" ? blogCardHtml(title, description, host) : defaultCardHtml();

  // shareCardResponse strips whitespace between tags (it would shift the layout) and answers a failed render with 503.
  return shareCardResponse(drawShareCard, {
    html,
    fonts: () => [
      { name: FONT, data: dmMono500, weight: 500, style: "normal" },
      { name: FONT_SANS, data: dmSans400, weight: 400, style: "normal" },
      { name: FONT_SANS, data: dmSans500, weight: 500, style: "normal" },
      { name: FONT_SANS, data: dmSans600, weight: 600, style: "normal" },
    ],
  });
}
