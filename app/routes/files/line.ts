import { shareCardResponse } from "@dustinedwards/site-runtime/share-card";
import { drawShareCard } from "@dustinedwards/site-runtime/share-card-draw";

import dmMono500 from "~/assets/fonts/dm-mono-500.bin";
import {
  LINE_DRAWING,
  LINE_WIDTH,
  lineHeight,
  lineHtml,
  readLinePath,
} from "~/lib/integrations/progress-line";

import type { Route } from "./+types/line";

/** /line/soft/R4h-E1d-r2d.png: a recovery's or dispute's line, for a message in another tool. */
export async function loader({ params, request }: Route.LoaderArgs) {
  const line = readLinePath(params.kind, params.file);
  if (!line) throw new Response("Not found", { status: 404 });
  const { origin, pathname } = new URL(request.url);
  return shareCardResponse(drawShareCard, {
    html: () => lineHtml(line.kind, line.stops),
    fonts: () => [{ name: "DM Mono", data: dmMono500, weight: 500, style: "normal" }],
    width: LINE_WIDTH,
    height: lineHeight(line.kind),
    cacheKey: `${origin}${pathname}${LINE_DRAWING}`,
    headers: { "Cache-Control": "public, max-age=31536000, immutable" },
  });
}
