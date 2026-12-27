import { resolveProductFromPath, type ProductKey } from "./manifest";

export interface NavContext {
  /** The URL's own product, the console ("dashboard") on a platform or admin page. */
  activeProductKey: ProductKey;
  /** Settings, billing, help, admin: no product-specific links. */
  isPlatformPage: boolean;
}

/** From the path alone, no database read. */
export function resolveNavContext(pathname: string): NavContext {
  const currentProduct = resolveProductFromPath(pathname);
  return {
    activeProductKey: currentProduct ?? "dashboard",
    isPlatformPage: currentProduct === null,
  };
}
