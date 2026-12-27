import { limitedResponse } from "@dustinedwards/site-runtime/rate-limit";

import { getBetterAuth } from "~/lib/auth";
import { checkAuthLimit } from "~/lib/auth/rate-limit.server";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Route } from "./+types/auth";

// loader serves GET, action the rest.
async function handle({ request, context }: Route.LoaderArgs | Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  return (await getBetterAuth(env)).handler(request);
}

export function loader(args: Route.LoaderArgs) {
  return handle(args);
}

// A POST can test a passkey or send mail, so it spends the pages' budget. GET is not counted.
export async function action(args: Route.ActionArgs) {
  if (args.request.method === "POST") {
    const { env } = args.context.get(cloudflareContext);
    const refusal = await checkAuthLimit(env, args.request, "credential");
    if (refusal) return limitedResponse(refusal);
  }
  return handle(args);
}
