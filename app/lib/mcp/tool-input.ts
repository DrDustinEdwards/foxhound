import { pageCursor, readPageCursor } from "@dustinedwards/site-runtime/encoding";

import { appOrigin } from "~/lib/app-origin";
import { openPath } from "~/lib/nav/open-path";

import { type McpToolAnnotations, type McpToolContext, ToolInputError } from "./registry";

export type ToolArgs = Record<string, unknown>;

/** `required` names only fields always present. Nested shapes are left open. */
export function result(fields: string[], required: string[] = fields) {
  return {
    type: "object" as const,
    properties: Object.fromEntries(fields.map((field) => [field, {}])),
    required,
  };
}

export const READ: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export function stringArg(args: ToolArgs, name: string): string | null {
  const raw = args[name];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export function required(args: ToolArgs, name: string, from: string): string {
  const value = stringArg(args, name);
  if (value === null) throw new ToolInputError(`Missing required argument ${name}. ${from}`);
  return value;
}

// Every list takes an optional `cursor` and answers `has_more` and `next_cursor`. A cursor is opaque, names its
// tool and carries only a position: the account still comes from the key.

export const CURSOR_PROPERTY = {
  type: "string",
  description: "Omit for the first page. To read on, pass next_cursor from the previous answer.",
} as const;

export function cursorOffset(tool: string, args: ToolArgs): number {
  const raw = args["cursor"];
  if (raw === undefined || raw === null || raw === "") return 1;
  const refusal = new ToolInputError(
    `That cursor was not issued by ${tool}. Omit cursor to start from the first page.`,
  );
  const p = typeof raw === "string" ? readPageCursor(tool, raw) : null;
  if (p === null || p < 1) throw refusal;
  return p;
}

/** Where the merchant does what no tool does, on this account. */
export const pageUrl = (ctx: McpToolContext, path: string): string =>
  `${appOrigin(ctx.env)}${openPath(ctx.accountId, path)}`;

/** At least 1: an empty list is page 1 of 1. */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function pageInfo(tool: string, page: number, totalPages: number) {
  const hasMore = page < totalPages;
  return { has_more: hasMore, next_cursor: hasMore ? pageCursor(tool, page + 1) : null };
}

export function slicePage<T>(tool: string, rows: T[], page: number, pageSize: number) {
  const items = rows.slice((page - 1) * pageSize, page * pageSize);
  return { items, total: rows.length, ...pageInfo(tool, page, pageCount(rows.length, pageSize)) };
}

/** A refused apply becomes a tool error with the form's own words. */
export function applied<T>(
  result: { ok: true; fields: string[]; state: T } | { ok: false; error: string },
): { updated: string[]; state: T } {
  if (!result.ok) throw new ToolInputError(result.error);
  return { updated: result.fields, state: result.state };
}
