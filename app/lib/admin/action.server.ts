import { readForm } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import type { RouterContextProvider } from "react-router";

import { getDb } from "~/db";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { adminContext } from "./context";

/** What an admin page's form action starts from: the environment, the signed-in admin, the database and the posted form. */
export async function readAdminPost({
  context,
  request,
}: {
  context: Readonly<RouterContextProvider>;
  request: Request;
}) {
  const { env } = context.get(cloudflareContext);
  return {
    env,
    auth: context.get(adminContext),
    db: getDb(env),
    form: await readForm(request, BODY_MAX_BYTES),
  };
}
