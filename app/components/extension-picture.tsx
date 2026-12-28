const PHONE_HEIGHT = { capture: 796, pdf: 756 };

/** A real screen of the Chrome extension in the theme of the page: the page and the side panel, or the panel alone on a phone. Files: public/extension. */
export function ExtensionPicture({ name, alt }: { name: "capture" | "pdf"; alt: string }) {
  return (["dark", "light"] as const).map((theme) => (
    <picture key={theme} className="fh-extension-picture" data-on={theme}>
      <source
        media="(width < 40rem)"
        srcSet={`/extension/${name}-${theme}-phone.webp`}
        width={400}
        height={PHONE_HEIGHT[name]}
      />
      <img
        src={`/extension/${name}-${theme}.webp`}
        width={1280}
        height={800}
        alt={alt}
        loading="lazy"
      />
    </picture>
  ));
}
