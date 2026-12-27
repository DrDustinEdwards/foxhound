import { preloads } from "@dustinedwards/site-runtime/preload";

import dmMono400 from "capsomer/fonts/dm-mono-400.woff2?url";
import dmMono500 from "capsomer/fonts/dm-mono-500.woff2?url";
import dmSansVariable from "capsomer/fonts/dm-sans-variable.woff2?url";

// Declared once, for root.tsx's `links` and the `Link` header workers/app.ts sends as Early Hints. site-runtime
// adds `crossorigin`, or the font is fetched twice.
export const FONT_PRELOADS = [
  { href: dmSansVariable, as: "font", type: "font/woff2" },
  { href: dmMono400, as: "font", type: "font/woff2" },
  { href: dmMono500, as: "font", type: "font/woff2" },
] as const;

export const PRELOADS = preloads([...FONT_PRELOADS]);
