// Build the icon set from Foxhound's one mark (app/lib/brand/hound-mark.ts): `npm install --no-save @resvg/resvg-js@2.6.2 && node scripts/build-icons.mjs`. Run by hand when the mark changes; the output is committed, so a fresh clone needs no rasteriser. Node reads the .ts module directly (type stripping, Node 22.18 and later), so the path data has one home. It writes public/favicon.svg (the mark in the header band's amber on the dark rounded square, so it reads in a light and a dark browser tab alike), then Prelum's prelum-icons draws the shared icon set from it on the brand amber: favicon.ico, icon.svg, apple-touch-icon.png, icon-192.png, icon-512.png and icon-maskable-512.png. It also writes the Stripe App's one-color brand icon (stripe-app/src/views/brand_icon.svg, the mark in the band's dark ink, which Stripe shows on the amber brandColor). Look at each PNG before committing. The mark is a PLACEHOLDER hound head until the real logo is picked.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { HOUND_MARK_PATH, HOUND_MARK_VIEWBOX } from "../app/lib/brand/hound-mark.ts";

const pub = new URL("../public/", import.meta.url);
const bin = new URL("../node_modules/@drdustinedwards/site-helpers/bin/icons.mjs", import.meta.url);

// The band's colors (app/app.css: --bg in the dark theme, --header-brand). This
// script is outside app/, where the raw-hex rule (devkit-tokens)
// does not reach, because an SVG favicon cannot read CSS custom properties.
const SQUARE = "#111210";
const AMBER = "#f0b429";

// The mark sits in a 26 square centered on the 32 tile, 3 from each edge.
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <!-- PLACEHOLDER: a hound's head until Dustin picks the real logo (capsomer #65 item 15).
       Built by scripts/build-icons.mjs from app/lib/brand/hound-mark.ts; do not edit by hand. -->
  <rect width="32" height="32" rx="6" fill="${SQUARE}"/>
  <svg x="3" y="3" width="26" height="26" viewBox="${HOUND_MARK_VIEWBOX}">
    <path fill="${AMBER}" fill-rule="evenodd" d="${HOUND_MARK_PATH}"/>
  </svg>
</svg>
`;

const favicon = new URL("favicon.svg", pub);
writeFileSync(favicon, svg);

// The Stripe App's brandIcon: a square, one-color SVG that contrasts with its amber brandColor (Stripe's SignInView
// and ContextView props).
const INK = "#0d0e0c";
writeFileSync(
  new URL("../stripe-app/src/views/brand_icon.svg", import.meta.url),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${HOUND_MARK_VIEWBOX}"><path fill="${INK}" fill-rule="evenodd" d="${HOUND_MARK_PATH}"/></svg>\n`,
);
execFileSync(
  process.execPath,
  [
    fileURLToPath(bin),
    "--svg",
    fileURLToPath(favicon),
    "--background",
    AMBER,
    "--out",
    fileURLToPath(pub),
  ],
  { stdio: "inherit" },
);

// The Stripe App's logo (stripe-app.json "icon" and the listing): Stripe wants a full-bleed square, at least 300 px,
// with no rounded corners or transparent edges, and rounds it itself. The same tile as favicon.svg, drawn to the edge.
const listing = svg.replace(' rx="6"', "");
// Named in a variable: the package is installed by hand (--no-save, see the top of this file), so it is not a dependency Knip should list.
const resvgPackage = "@resvg/resvg-js";
const { Resvg } = await import(resvgPackage);
writeFileSync(
  new URL("../stripe-app/icon.png", import.meta.url),
  new Resvg(listing, { fitTo: { mode: "width", value: 512 } }).render().asPng(),
);
