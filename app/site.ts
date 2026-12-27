import { startIslands } from "@dustinedwards/devkit/islands";
import { startPage } from "@dustinedwards/site-runtime/page-client";

// The one script a public marketing page runs, /site.js: those pages send no React. A `hydrate: true` page leaves it out, so React and an island never wire the same markup twice.
// startPage first: the Trusted Types default policy and INP reporting.
startPage();
startIslands();
