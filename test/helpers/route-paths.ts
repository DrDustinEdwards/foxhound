import routes from "~/routes";

// The real route tree (app/routes.ts), walked the way React Router resolves it.

export interface RouteConfigEntry {
  path?: string;
  index?: boolean;
  file?: string;
  children?: RouteConfigEntry[];
}

/** One entry of the tree with the full path it serves; a layout (no path, no index) carries its parent's. */
export interface RouteTableRow {
  path: string;
  file?: string;
  /** A layout serves no URL of its own. */
  layout: boolean;
}

export const ROUTES = routes as unknown as RouteConfigEntry[];

/** Every entry under `entries`, depth first. An index route can also carry a path (prefix() bakes the full
 *  relative path onto every entry it wraps, its index too), so a path always wins; a bare index resolves to
 *  its parent's path. */
export function routeTable(entries: RouteConfigEntry[] = ROUTES, parentPath = ""): RouteTableRow[] {
  return entries.flatMap((entry) => {
    let path = parentPath;
    if (entry.path) {
      const segment = entry.path.replace(/^\/+|\/+$/g, "");
      path = parentPath === "" ? `/${segment}` : `${parentPath}/${segment}`;
    } else if (entry.index) {
      path = parentPath === "" ? "/" : parentPath;
    }
    const row = { path, file: entry.file, layout: !entry.path && !entry.index };
    return [row, ...routeTable(entry.children ?? [], entry.path ? path : parentPath)];
  });
}

/** Every URL path the tree serves, dynamic segments included as written. */
export function routePaths(entries: RouteConfigEntry[] = ROUTES): Set<string> {
  return new Set(
    routeTable(entries)
      .filter((r) => !r.layout)
      .map((r) => r.path),
  );
}

export function findByFile(entries: RouteConfigEntry[], file: string): RouteConfigEntry | null {
  for (const entry of entries) {
    if (entry.file === file) return entry;
    const found = findByFile(entry.children ?? [], file);
    if (found) return found;
  }
  return null;
}
