// Build the icons from app/lib/brand/hound-mark.ts: `npm install --no-save @resvg/resvg-js@2.6.2 && node scripts/build-icons.mjs`. Run by hand when the mark changes (output is committed), and look at each PNG. apple-touch and maskable icons sit on the dark tile: iOS fills transparency with black and a maskable icon needs a full square.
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

// The band's colors (app/app.css --bg dark, --header-brand); an SVG favicon cannot read CSS custom properties.
const SQUARE = "#111210";
const AMBER = "#f0b429";

// A square box, so the .ico sizes come out square.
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

// The Stripe App's brandIcon: one color, contrasting with its amber brandColor.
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

// Stripe wants a full-bleed square, 300 px or more, with no rounded corners or transparency.
const listing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" fill="${SQUARE}"/>
  <svg x="3" y="3" width="26" height="26" viewBox="${HOUND_MARK_VIEWBOX}">
    <path fill="${AMBER}" fill-rule="evenodd" d="${HOUND_MARK_PATH}"/>
  </svg>
</svg>`;
// Named in a variable: installed by hand, so Knip should not list it.
const resvgPackage = "@resvg/resvg-js";
const { Resvg } = await import(resvgPackage);
writeFileSync(
  new URL("../stripe-app/icon.png", import.meta.url),
  new Resvg(listing, { fitTo: { mode: "width", value: 512 } }).render().asPng(),
);

// The Chrome extension's icons.
for (const size of [16, 48, 128])
  writeFileSync(
    new URL(`../extension/icons/${size}.png`, import.meta.url),
    new Resvg(listing, { fitTo: { mode: "width", value: size } }).render().asPng(),
  );
