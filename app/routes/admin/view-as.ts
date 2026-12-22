// POST /admin/view-as: start a read-only "View as merchant" and land in that merchant's app.
import { data, redirect } from "react-router";

import { readAdminPost } from "~/lib/admin/action.server";
import { startImpersonation } from "~/lib/admin/impersonation.server";

import type { Route } from "./+types/view-as";

export async function action({ request, context }: Route.ActionArgs) {
  const { auth: admin, db, form } = await readAdminPost({ context, request });
  const accountId = String(form.get("accountId") ?? "");
  const started = accountId
    ? await startImpersonation(db, { adminEmail: admin.email, accountId, now: new Date() })
    : null;
  if (!started) return data({ ok: false, error: "No such merchant." }, { status: 400 });
  return redirect("/console", { headers: { "Set-Cookie": started.setCookie } });
}
