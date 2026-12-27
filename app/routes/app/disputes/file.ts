import { buildPolicy } from "@dustinedwards/site-runtime/csp";
import { UPLOAD_HEADERS } from "@dustinedwards/site-runtime/headers";

import { accountScope } from "~/lib/auth/context";
import { readEvidenceFile } from "~/lib/disputes/evidence-files.server";

import type { Route } from "./+types/file";
import { contentDisposition } from "@dustinedwards/site-runtime/r2-object";

// The bucket has no signed URLs, so the Worker checks the row under the signed-in account and streams it. It is someone's customer data: inert (UPLOAD_HEADERS) except the PDF policy below, and not cached.

/** Chrome will not run its PDF viewer in a sandboxed document, so this allows only the viewer's embed. */
const PDF_POLICY = buildPolicy([
  "default-src 'none'",
  "object-src 'self'",
  "style-src 'unsafe-inline'",
  "frame-ancestors 'none'",
]);

export async function loader({ context, params }: Route.LoaderArgs) {
  const { env, db, accountId } = accountScope(context);
  const result = await readEvidenceFile(db, env.EVIDENCE, {
    accountId,
    disputeId: params.id,
    evidenceId: params.fileId,
  });
  if (result.outcome === "uploads_unavailable") {
    return Response.json({ error: "uploads_unavailable" }, { status: 503 });
  }
  if (result.outcome === "not_found") {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return new Response(result.body, {
    headers: {
      ...UPLOAD_HEADERS,
      ...(result.contentType === "application/pdf"
        ? { "Content-Security-Policy": PDF_POLICY }
        : {}),
      "Content-Type": result.contentType,
      "Content-Disposition": contentDisposition("inline", result.name),
    },
  });
}
