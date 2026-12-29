// FOXHOUND_ORIGIN points a developer's copy at another server; in Zapier it is unset.
const ORIGIN = process.env.FOXHOUND_ORIGIN || "https://foxhoundapp.com";

exports.api = (path) => `${ORIGIN}/api/v1/${path}`;
