import { readText } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { logEvent } from "@dustinedwards/site-runtime/log";
import type { RouterContextProvider } from "react-router";
import type Stripe from "stripe";

import { WEBHOOK_BODY_MAX_BYTES } from "~/lib/http/body";
import { isWithinRateLimit } from "~/lib/http/rate-limit";
import { getStripe } from "~/lib/stripe/client";

const SIGNATURE_REPORTS_PER_HOUR = 5;

/** The endpoints are public, so only a few reports an hour reach Sentry (a secret-rotation slip must be seen); the
 *  rest go to the Workers log. */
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
    // An error line is also a Sentry report.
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
 * A missing signing secret fails closed with a 500, so Stripe retries instead of dropping events. Several secrets
 * mean one URL serves several Stripe endpoints, each signing with its own.
 */
async function verifyStripeRequest(
  request: Request,
  env: Env,
  secrets: { secret: string | undefined; testOnly: boolean }[],
  endpoint: string,
): Promise<Stripe.Event | Response> {
  if (request.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }
  const configured = secrets.filter((s): s is { secret: string; testOnly: boolean } => !!s.secret);
  if (configured.length === 0) {
    return new Response("webhook not configured", { status: 500 });
  }
  const payload = await readText(request, WEBHOOK_BODY_MAX_BYTES);
  const signature = request.headers.get("stripe-signature") ?? "";
  let failure: unknown;
  for (const { secret, testOnly } of configured) {
    let event: Stripe.Event;
    try {
      event = await getStripe(env).webhooks.constructEventAsync(payload, signature, secret);
    } catch (err) {
      failure = err;
      continue;
    }
    // The mode follows the secret that signed, never the body: a test secret may only produce a test event, so its
    // holder cannot reach the live ledger with livemode true or absent (read as live).
    if (testOnly && event.livemode !== false) {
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

/** The loader answers GET with a 405, since a GET never reaches the action. */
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
          { secret: env[options.secretKey], testOnly: false },
          ...(options.alsoSecretKeys ?? []).map((key) => ({
            secret: env[key],
            // The test-mode endpoint and the sandbox endpoint only ever carry events that are not live.
            testOnly: key !== "STRIPE_APP_WEBHOOK_SECRET",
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
