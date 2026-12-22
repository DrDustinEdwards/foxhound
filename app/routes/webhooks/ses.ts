import { readText } from "@dustinedwards/site-runtime/body";
import { safeEqual } from "@dustinedwards/site-runtime/compare";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { logEvent } from "@dustinedwards/site-runtime/log";

import { getDb } from "~/db";
import { SES_EVENTS_HEADER } from "~/lib/email/constants";
import { recordEmailEvent } from "~/lib/email/events";
import { WEBHOOK_BODY_MAX_BYTES } from "~/lib/http/body";

import type { Route } from "./+types/ses";

// Amazon SES's bounces and complaints (/webhooks/ses), delivered by an EventBridge API destination whose connection
// adds the secret header (aws/ses-sending.json). They go where Cloudflare's go: recordEmailEvent. EventBridge retries
// 401 and 5xx for 24 hours, so a secret being rotated or a failed write loses nothing; it does not retry a 400.
export function loader() {
  return new Response("method not allowed", { status: 405, headers: { Allow: "POST" } });
}

export async function action({ request, context }: Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  if (request.method !== "POST") return loader();
  if (!env.SES_EVENTS_SECRET) return new Response("webhook not configured", { status: 503 });
  if (!(await safeEqual(request.headers.get(SES_EVENTS_HEADER), env.SES_EVENTS_SECRET))) {
    logEvent("ses_event_unauthorized", {}, { level: "warn" });
    return new Response("unauthorized", { status: 401 });
  }
  const text = await readText(request, WEBHOOK_BODY_MAX_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response("invalid body", { status: 400 });
  }
  return Response.json({ outcome: await recordEmailEvent(getDb(env), body, new Date()) });
}
