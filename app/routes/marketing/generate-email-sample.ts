import { refuseCrossSite } from "@dustinedwards/site-runtime/origin";
import { data, redirect } from "react-router";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { isIpWithinRateLimit, isWithinRateLimit } from "~/lib/http/rate-limit";
import {
  BOT_CHECK_FIELD,
  MARKETING_EMAIL_CATEGORIES,
  type MarketingEmailCategory,
} from "~/lib/marketing/email-sample";
import { generateMarketingEmailSample } from "~/lib/marketing/home-email-sample.server";

import type { Route } from "./+types/generate-email-sample";
import { readForm } from "@dustinedwards/site-runtime/body";
import { turnstileSiteKey, verifyTurnstile } from "@dustinedwards/site-runtime/turnstile";
import { BODY_MAX_BYTES } from "~/lib/http/body";

// Live generation for the home page's email generator: unauthenticated, so abuse protection is mandatory. The rate limit is a dedicated bucket checked here in the action (not the shared top-level limitPublicActions path). Over the limit (429) or when generation fails (503), the action answers { error: true } and the generator shows "Generation failed. Try again.", rather than passing a stored sample off as one generated in real time.
const UNAVAILABLE = { error: true } as const;

function isValidCategory(value: string): value is MarketingEmailCategory {
  return (MARKETING_EMAIL_CATEGORIES as string[]).includes(value);
}

// POST only. A stray GET (crawler, prefetch) has nothing to render here, so it bounces to the home page instead of erroring.
export function loader() {
  return redirect("/");
}

export async function action({ request, context }: Route.ActionArgs) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  const { env } = context.get(cloudflareContext);
  let form: FormData;
  try {
    form = await readForm(request, BODY_MAX_BYTES);
  } catch (err) {
    if (err instanceof Response) throw err;
    console.error("marketing email sample: unreadable form body", err);
    return data(UNAVAILABLE, { status: 400 });
  }
  const categoryInput = String(form.get("category") ?? "");
  const category: MarketingEmailCategory = isValidCategory(categoryInput) ? categoryInput : "soft";

  // Fail closed: this spends the Anthropic key. One visitor gets 3 a minute and 10 an hour; the last bucket caps all visitors at 100 an hour (Dustin, 2026-12-25).
  const allowed =
    (await isIpWithinRateLimit(
      env,
      request,
      "marketing_email_sample",
      { max: 3, windowMs: 60_000 },
      { failClosed: true },
    )) &&
    (await isIpWithinRateLimit(
      env,
      request,
      "marketing_email_sample_hour",
      { max: 10, windowMs: 3_600_000 },
      { failClosed: true },
    )) &&
    (await isWithinRateLimit(env, "sample_all", "all", 100, 3_600_000, {
      failClosed: true,
    }));
  if (!allowed) return data(UNAVAILABLE, { status: 429 });

  // The bot check, when the site has its keys: a script with no browser has no token. After the limits, so a flood of
  // tokenless posts costs no call to Cloudflare either.
  if (turnstileSiteKey(env)) {
    const check = await verifyTurnstile(
      String(form.get(BOT_CHECK_FIELD) ?? ""),
      env.TURNSTILE_SECRET_KEY,
      {
        remoteIp: request.headers.get("CF-Connecting-IP"),
        hostname: new URL(request.url).hostname,
      },
    );
    if (!check.ok) return data(UNAVAILABLE, { status: 403 });
  }

  try {
    const copy = await generateMarketingEmailSample(env, category);
    return data(copy);
  } catch (err) {
    console.error("marketing email sample generation failed", err);
    return data(UNAVAILABLE, { status: 503 });
  }
}
