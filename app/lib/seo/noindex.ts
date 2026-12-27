import type { MiddlewareFunction } from "react-router";

/** The layouts of these pages also send `X-Robots-Tag`. */
export const NOINDEX = { name: "robots", content: "noindex" } as const;

export function noindexMeta(title: string) {
  const tags = [{ title }, NOINDEX];
  return () => tags;
}

/** For a layout's middleware: covers responses with no `<head>` too. */
export const noindexHeader: MiddlewareFunction<Response> = async (_args, next) => {
  const response = await next();
  response.headers.set("X-Robots-Tag", "noindex");
  return response;
};
