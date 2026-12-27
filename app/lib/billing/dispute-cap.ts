import { DISPUTE_FEE_CAP_CENTS } from "~/lib/constants";
import { STRIPE_PREVIEW_API_VERSION } from "~/lib/stripe/constants";
import { fromMajorUnits } from "@dustinedwards/site-runtime/money";
import { getStripe } from "~/lib/stripe/client";

import { errorMessage } from "@dustinedwards/site-runtime/log";

// stripe@23.0.1 ships no `fxQuotes` resource, so the call goes through `stripe.rawRequest`, which still
// carries the SDK's auth, retries and idempotency.

export interface ResolvedDisputeCap {
  /** The cap to apply, in the DISPUTE's minor units. */
  capMinorUnits: number;
  /** USD to the dispute currency. Null for a USD dispute. */
  rate: number | null;
  quoteId: string | null;
  quotedAt: Date | null;
}

class DisputeCapQuoteError extends Error {
  constructor(currency: string, cause: unknown) {
    super(`fx quote for usd->${currency} failed: ${errorMessage(cause)}`);
    this.name = "DisputeCapQuoteError";
  }
}

interface FxQuoteResponse {
  id?: string;
  rates?: Record<string, { exchange_rate?: number } | undefined>;
}

/**
 * The USD 500 cap in one dispute's currency, at today's rate. A failed quote throws, leaving the fee unpriced: never
 * fall back to the USD figure, which would invoice a number nobody chose.
 */
export async function resolveDisputeCap(
  env: Env,
  currency: string,
  now: Date,
): Promise<ResolvedDisputeCap> {
  const code = currency.toLowerCase();
  if (code === "usd") {
    // A USD dispute must not depend on an external call to resolve.
    return {
      capMinorUnits: DISPUTE_FEE_CAP_CENTS,
      rate: null,
      quoteId: null,
      quotedAt: null,
    };
  }

  let quote: FxQuoteResponse;
  try {
    // Stripe takes one to_currency and a list of from_currencies; rates are keyed by the source, so the rate is at
    // rates.usd.
    quote = (await getStripe(env).rawRequest(
      "POST",
      "/v1/fx_quotes",
      {
        to_currency: code,
        "from_currencies[0]": "usd",
        lock_duration: "none",
      },
      { apiVersion: STRIPE_PREVIEW_API_VERSION },
    )) as FxQuoteResponse;
  } catch (err) {
    throw new DisputeCapQuoteError(code, err);
  }

  const rate = quote.rates?.usd?.exchange_rate;
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
    throw new DisputeCapQuoteError(code, new Error("quote carried no usable exchange rate"));
  }

  // Convert in major units, so a zero-decimal currency is not capped 100 times too high.
  const capMajor = (DISPUTE_FEE_CAP_CENTS / 100) * rate;
  return {
    capMinorUnits: fromMajorUnits(capMajor, code),
    rate,
    quoteId: quote.id ?? null,
    quotedAt: now,
  };
}
