import sanitizeHtml from "sanitize-html";

// AI dunning bodies are generated and sanitized, never customer-written, but the preview renders them to a merchant.
const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ["p", "br", "strong", "em", "a", "ul", "ol", "li"],
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  // vite.config.ts aliases postcss to a stub that throws.
  parseStyleAttributes: false,
};

export function sanitizeEmailPreviewHtml(html: string): string {
  return sanitizeHtml(html, SANITIZE_OPTIONS);
}
