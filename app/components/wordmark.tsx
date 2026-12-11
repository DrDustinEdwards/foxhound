// --wordmark follows the theme, so on the always-dark chrome (the header band, the footer) it would
// vanish in light mode: those callers pass tone="chrome". size="title" is for a page that shows the
// wordmark as a 20px mark above its content rather than in a header.
export function Wordmark({
  tone = "auto",
  size = "header",
}: {
  tone?: "auto" | "chrome";
  size?: "header" | "title";
}) {
  const textClass = tone === "chrome" ? "fh-chrome-text" : "fh-wordmark-ink";
  const sizeClass = size === "title" ? "fh-title" : "fh-wordmark-size";
  // The x is the brand accent, amber: the chrome's own amber on the
  // always-dark chrome, the page's brand text on a theme-switching surface.
  const xClass = tone === "chrome" ? "fh-chrome-brand" : "fh-brand";
  return (
    <span className={`fh-wordmark-label fh-mono ${sizeClass} fh-medium ${textClass}`}>
      fo<span className={xClass}>x</span>hound
    </span>
  );
}
