import { readText } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { logEvent } from "@dustinedwards/site-runtime/log";
import type { RouterContextProvider } from "react-router";
import type Stripe from "stripe";

import { WEBHOOK_BODY_MAX_BYTES } from "~/lib/http/body";
import { isWithinRateLimit } from "~/lib/http/rate-limit";
import { constructStripeEvent } from "~/lib/stripe/webhook";

const SIGNATURE_REPORTS_PER_HOUR = 5;

/**
 * A webhook whose signature failed. A secret-rotation slip stops payment ingestion, so make it
 * visible; but the endpoints are public and every junk POST lands here too. The rest go to the
 * Workers log only. The context carries no secret material.
 */
async function reportBadSignature(
  env: Env,
  endpoint: string,
  err: unknown,
  hasSignature: boolean,
): Promise<void> {
  const scope = `${endpoint}-signature`;
  let withinCap = false;
  try {
    withinCap = await isWithinRateLimit(
      env,
      "sentry",
      scope,
      SIGNATURE_REPORTS_PER_HOUR,
      3_600_000,
      { failClosed: true },
    );
  } catch {
    // The limiter is unavailable: treat the cap as spent.
  }
  if (withinCap) {
    // An error line is also a Sentry report (site-runtime ./log).
    logEvent(
      "stripe_webhook_signature_invalid",
      { endpoint, reported: true, has_signature: hasSignature, error: err },
      { level: "error" },
    );
  } else {
    logEvent("stripe_webhook_signature_invalid", { endpoint, reported: false }, { level: "warn" });
  }
}

/**
 * The front of both Stripe webhook endpoints: a POST, a configured signing secret (a missing one
 * fails closed with a 500 so Stripe retries instead of dropping events), a bounded body, and a
 * signature verified against one of the endpoint's secrets. More than one secret means one URL serves
 * more than one Stripe endpoint, each signing with its own: an unset one is skipped.
 */
async function verifyStripeRequest(
  request: Request,
  env: Env,
  secrets: { secret: string | undefined; sandboxOnly: boolean }[],
  endpoint: string,
): Promise<Stripe.Event | Response> {
  if (request.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }
  const configured = secrets.filter((s) => !!s.secret) as {
    secret: string;
    sandboxOnly: boolean;
  }[];
  if (configured.length === 0) {
    return new Response("webhook not configured", { status: 500 });
  }
  const payload = await readText(request, WEBHOOK_BODY_MAX_BYTES);
  const signature = request.headers.get("stripe-signature") ?? "";
  let failure: unknown;
  for (const { secret, sandboxOnly } of configured) {
    let event: Stripe.Event;
    try {
      event = await constructStripeEvent(env, payload, signature, secret);
    } catch (err) {
      failure = err;
      continue;
    }
    // The mode follows the secret that signed the event, never the body: the sandbox endpoint's secret
    // may only produce a sandbox event, so whoever holds it cannot sign a body with livemode true (or
    // none, which the processor reads as live) and reach the live ledger.
    if (sandboxOnly && event.livemode !== false) {
      logEvent(
        "stripe_webhook_mode_mismatch",
        { endpoint, event_id: event.id, livemode: event.livemode ?? null },
        { level: "error" },
      );
      return new Response("invalid signature", { status: 400 });
    }
    return event;
  }
  await reportBadSignature(env, endpoint, failure, signature.length > 0);
  return new Response("invalid signature", { status: 400 });
}

/**
 * A Stripe webhook route's loader and action. A GET never reaches the action, and without a loader
 * it rendered as a 400 "Unexpected Server Error". `secretKey` names the signing secret in the
 * environment, and `alsoSecretKeys` other endpoints' secrets for the same URL; `endpoint` and `errorScope` name the endpoint in Sentry.
 */
export function stripeWebhookRoute(options: {
  secretKey: "STRIPE_WEBHOOK_SECRET" | "STRIPE_PLATFORM_WEBHOOK_SECRET";
  alsoSecretKeys?: (
    | "STRIPE_TEST_WEBHOOK_SECRET"
    | "STRIPE_APP_TEST_WEBHOOK_SECRET"
    | "STRIPE_APP_WEBHOOK_SECRET"
  )[];
  endpoint: string;
  errorScope: string;
  process: (
    env: Env,
    event: Stripe.Event,
    now: Date,
  ) => Promise<{ status: string; message?: string }>;
}) {
  return {
    loader() {
      return new Response("method not allowed", { status: 405, headers: { Allow: "POST" } });
    },
    async action({
      request,
      context,
    }: {
      request: Request;
      context: Readonly<RouterContextProvider>;
    }) {
      const { env } = context.get(cloudflareContext);
      const event = await verifyStripeRequest(
        request,
        env,
        [
          { secret: env[options.secretKey], sandboxOnly: false },
          ...(options.alsoSecretKeys ?? []).map((key) => ({
            secret: env[key],
            // The test-mode endpoint and the sandbox endpoint only ever carry events that are not live.
            sandboxOnly: key !== "STRIPE_APP_WEBHOOK_SECRET",
          })),
        ],
        options.endpoint,
      );
      if (event instanceof Response) return event;
      const outcome = await options.process(env, event, new Date());
      if (outcome.status === "error") {
        logEvent(
          "stripe_webhook_processing_failed",
          {
            scope: options.errorScope,
            event_type: event.type,
            event_id: event.id,
            error: new Error(outcome.message),
          },
          { level: "error" },
        );
        return new Response("processing error", { status: 500 });
      }
      return Response.json({ received: true, outcome: outcome.status });
    },
  };
}
