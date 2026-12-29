import { useRouteLoaderData } from "react-router";

import { DEFAULT_THEME, type Theme } from "~/lib/theme";
import type { loader as rootLoader } from "~/root";

const PHONE_HEIGHT = { capture: 796, pdf: 756 };
type Name = keyof typeof PHONE_HEIGHT;

export const extensionImagePath = (name: Name, theme: Theme) => `/extension/${name}-${theme}.webp`;

/**
 * A real screen of the Chrome extension in the theme of the page: the page and the side panel, or the panel alone on a
 * phone. Files: public/extension. `priority` is for a picture at the top of its page: the theme the server drew loads
 * first, and the other stays lazy so it is not fetched.
 */
export function ExtensionPicture({
  name,
  alt,
  priority = false,
}: {
  name: Name;
  alt: string;
  priority?: boolean;
}) {
  const shown = useRouteLoaderData<typeof rootLoader>("root")?.theme ?? DEFAULT_THEME;
  return (["dark", "light"] as const).map((theme) => {
    const first = priority && theme === shown;
    return (
      <picture key={theme} className="fh-extension-picture" data-on={theme}>
        <source
          media="(width < 40rem)"
          srcSet={`/extension/${name}-${theme}-phone.webp`}
          width={400}
          height={PHONE_HEIGHT[name]}
        />
        <img
          src={extensionImagePath(name, theme)}
          srcSet={`/extension/${name}-${theme}-1200.webp 1200w, ${extensionImagePath(name, theme)} 2200w`}
          sizes="(width < 75rem) 100vw, 75rem"
          width={1280}
          height={800}
          alt={alt}
          loading={first ? "eager" : "lazy"}
          fetchPriority={first ? "high" : undefined}
          decoding="async"
        />
      </picture>
    );
  });
}
