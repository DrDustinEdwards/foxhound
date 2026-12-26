// Build the icon set from Foxhound's one mark (app/lib/brand/hound-mark.ts): `npm install --no-save @resvg/resvg-js@2.6.2 && node scripts/build-icons.mjs`. Run by hand when the mark changes; the output is committed, so a fresh clone needs no rasteriser. Node reads the .ts module directly (type stripping, Node 22.18 and later), so the path data has one home. It writes public/favicon.svg (the amber mark alone on a transparent square, which reads in a light and a dark browser tab), then Prelum's prelum-icons draws the shared icon set from it: favicon.ico, icon.svg, icon-192.png and icon-512.png keep the transparency, and apple-touch-icon.png and icon-maskable-512.png sit on the dark tile, since iOS fills transparency with black and a maskable icon needs a full square. It also writes the Stripe App's one-color brand icon (stripe-app/src/views/brand_icon.svg, the mark in the band's dark ink, which Stripe shows on the amber brandColor). Look at each PNG before committing.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  HOUND_MARK_PATH,
  HOUND_MARK_SQUARE_VIEWBOX,
  HOUND_MARK_VIEWBOX,
} from "../app/lib/brand/hound-mark.ts";

const pub = new URL("../public/", import.meta.url);
const bin = new URL("../node_modules/@drdustinedwards/site-helpers/bin/icons.mjs", import.meta.url);

// The band's colors (app/app.css: --bg in the dark theme, --header-brand). This
// script is outside app/, where the raw-hex rule (devkit-tokens)
// does not reach, because an SVG favicon cannot read CSS custom properties.
const SQUARE = "#111210";
const AMBER = "#f0b429";

// The favicon: the amber mark alone, in a square box so the .ico sizes come out square.
const MARK_BOX = "-33.5 0 368 368";
const favicon = new URL("favicon.svg", pub);
writeFileSync(
  favicon,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK_BOX}">
  <!-- Built by scripts/build-icons.mjs from app/lib/brand/hound-mark.ts; do not edit by hand. -->
  <path fill="${AMBER}" fill-rule="evenodd" d="${HOUND_MARK_PATH}"/>
</svg>
`,
);

// The Stripe App's brandIcon: a square, one-color SVG that contrasts with its amber brandColor (Stripe's SignInView
// and ContextView props).
const INK = "#0d0e0c";
writeFileSync(
  new URL("../stripe-app/src/views/brand_icon.svg", import.meta.url),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${HOUND_MARK_SQUARE_VIEWBOX}"><path fill="${INK}" fill-rule="evenodd" d="${HOUND_MARK_PATH}"/></svg>\n`,
);
execFileSync(
  process.execPath,
  [
    fileURLToPath(bin),
    "--svg",
    fileURLToPath(favicon),
    "--background",
    SQUARE,
    "--out",
    fileURLToPath(pub),
  ],
  { stdio: "inherit" },
);

// The Stripe App's logo (stripe-app.json "icon" and the listing): Stripe wants a full-bleed square, at least 300 px,
// with no rounded corners or transparent edges, and rounds it itself. The mark in a 26 square centered on a 32 tile of the dark.
const listing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" fill="${SQUARE}"/>
  <svg x="3" y="3" width="26" height="26" viewBox="${HOUND_MARK_VIEWBOX}">
    <path fill="${AMBER}" fill-rule="evenodd" d="${HOUND_MARK_PATH}"/>
  </svg>
</svg>`;
// Named in a variable: the package is installed by hand (--no-save, see the top of this file), so it is not a dependency Knip should list.
const resvgPackage = "@resvg/resvg-js";
const { Resvg } = await import(resvgPackage);
writeFileSync(
  new URL("../stripe-app/icon.png", import.meta.url),
  new Resvg(listing, { fitTo: { mode: "width", value: 512 } }).render().asPng(),
);

// The Chrome extension's icons (extension/manifest.json), on the same tile.
for (const size of [16, 48, 128])
  writeFileSync(
    new URL(`../extension/icons/${size}.png`, import.meta.url),
    new Resvg(listing, { fitTo: { mode: "width", value: size } }).render().asPng(),
  );
