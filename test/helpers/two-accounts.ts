import type Database from "better-sqlite3";

import { authContext } from "~/lib/auth/context";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { d1Over } from "./inmemory-db";

// Two merchants, Alpha and Beta, each with a full footprint across the merchant tables, for the
// cross-merchant tests (multi-account-isolation, cross-account-actions). Beta's magnitudes and row
// counts are larger, so a query that reads or writes the wrong merchant moves a number.

export const NOW = Date.parse("2026-08-23T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

export const A = "acct_alpha";
export const B = "acct_beta";
export const USER = "user_1";

export async function callWithParams(
  loader: unknown,
  context: unknown,
  params: Record<string, string>,
  path = "/detail",
): Promise<unknown> {
  return readable(
    await (loader as (a: unknown) => Promise<unknown>)({
      context,
      request: new Request(`https://foxhoundapp.test${path}`),
      params,
    }),
  );
}

export async function call(loader: unknown, context: unknown, path: string): Promise<unknown> {
  return readable(
    await (loader as (a: unknown) => Promise<unknown>)({
      context,
      request: new Request(`https://foxhoundapp.test${path}`),
      params: {},
    }),
  );
}

/** A loader that answers a Response (a CSV, a file) is compared by its status, type and body,
 *  which JSON.stringify of the Response object would drop. */
/** A Response a loader returned, read into plain fields so renders can be compared. */
export class Answered {
  constructor(
    readonly status: number,
    readonly type: string | null,
    readonly body: string,
  ) {}
}

async function readable(result: unknown): Promise<unknown> {
  if (!(result instanceof Response)) return result;
  return new Answered(result.status, result.headers.get("Content-Type"), await result.text());
}

export function contextFor(
  sqlite: Database.Database,
  accountId: string,
  accountName: string,
  bindings: Record<string, unknown> = {},
): unknown {
  return {
    get(key: unknown) {
      if (key === cloudflareContext) {
        return {
          env: { DB: d1Over(sqlite), ...bindings } as unknown as Env,
          ctx: { waitUntil() {} } as unknown as ExecutionContext,
        };
      }
      if (key === authContext) {
        return {
          userId: USER,
          userName: USER,
          email: "owner@alpha.test",
          membership: { memberId: `m_${accountId}`, accountId, accountName, role: "owner" },
          memberships: [
            { memberId: "m_a", accountId: A, accountName: "Alpha Ltd", role: "owner" },
            { memberId: "m_b", accountId: B, accountName: "Beta Ltd", role: "owner" },
          ],
          activeAccountId: accountId,
          isAdmin: false,
          isDemo: false,
          demoSignedIn: false,
        };
      }
      throw new Error("unexpected context key");
    },
  };
}

/** Seed one account's whole footprint. `mag` scales every magnitude and `rows`
 *  every count, so account B is never mistakable for account A. */
export function seedAccount(
  sqlite: Database.Database,
  accountId: string,
  name: string,
  mag: number,
  rows: number,
): void {
  const px = accountId.slice(5, 9);
  sqlite
    .prepare(
      "INSERT INTO accounts (id, name, created_at, theme, notification_email, digest_enabled, slack_notifications_enabled, audit_lookback_days, audit_auto_run, winback_notifications_enabled, expiring_card_notifications_enabled, merchant_industry, primary_customer_type, mrr_estimate_cents, dispute_product_description, onboarding_completed) VALUES (?, ?, ?, ?, ?, 1, 1, ?, 1, ?, ?, ?, ?, ?, ?, 1)",
    )
    .run(
      accountId,
      name,
      1_000,
      mag === 1 ? "dark" : "light",
      `alerts+${px}@test.test`,
      30 * mag,
      // The two feature toggles differ BY ACCOUNT, so /settings/features is
      // genuinely exercised by the differential rather than reporting the same
      // pair of booleans either way.
      mag === 1 ? 1 : 0,
      mag === 1 ? 0 : 1,
      `industry ${px}`,
      `customers ${px}`,
      50_000 * mag,
      `Products of ${px}`,
    );

  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'owner', 'active', 1000)",
    )
    .run(`m_${px}`, accountId, USER);

  sqlite
    .prepare(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, stripe_access_token, is_primary, name, sender_name, brand_voice, connected_at, created_at) VALUES (?, ?, ?, 'enc', 1, ?, ?, ?, ?, ?)",
    )
    .run(
      `conn_${px}`,
      accountId,
      `acct_stripe_${px}`,
      `Conn ${px}`,
      `Sender ${px}`,
      `voice of ${px}`,
      1_000,
      1_000,
    );

  for (let i = 1; i <= rows; i++) {
    const fpId = `fp_${px}_${i}`;
    sqlite
      .prepare(
        "INSERT INTO failed_payments (id, account_id, stripe_connection_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, customer_name, amount_cents, currency, decline_category, status, detected_at, is_renewal_noise) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'usd', 'soft', ?, ?, 0)",
      )
      .run(
        fpId,
        accountId,
        `conn_${px}`,
        `evt_${px}_${i}`,
        `in_${px}_${i}`,
        `cus_${px}_${i}`,
        `payer${i}@${px}.test`,
        `Payer ${px} ${i}`,
        1_000 * mag * i,
        i === 1 ? "recovered" : "active",
        NOW - 5 * DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO recovery_steps (id, account_id, failed_payment_id, step_type, step_number, scheduled_at, executed_at, result) VALUES (?, ?, ?, 'email_day1', 1, ?, ?, 'email_sent')",
      )
      .run(`${fpId}_s1`, accountId, fpId, NOW - 4 * DAY, NOW - 4 * DAY);

    if (i === 1) {
      sqlite
        .prepare(
          "INSERT INTO recovered_payments (id, account_id, failed_payment_id, recovered_at, amount_cents, currency, recovery_method, attribution_kind, recovered_by_step_id) VALUES (?, ?, ?, ?, ?, 'usd', 'retry', 'foxhound_retry', ?)",
        )
        .run(`rp_${px}_${i}`, accountId, fpId, NOW - 40 * DAY, 1_000 * mag * i, `${fpId}_s1`);
    }

    sqlite
      .prepare(
        "INSERT INTO disputes (id, account_id, stripe_dispute_id, stripe_charge_id, stripe_customer_id, customer_name, amount_cents, currency, reason, status, state, evidence_deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'usd', 'fraudulent', 'needs_response', 'pending_review', ?, ?)",
      )
      .run(
        `dsp_${px}_${i}`,
        accountId,
        `dp_${px}_${i}`,
        `ch_${px}_${i}`,
        `cus_${px}_${i}`,
        `Disputer ${px} ${i}`,
        5_000 * mag,
        NOW + 3 * DAY,
        NOW - DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO customer_context (id, account_id, stripe_customer_id, customer_name, customer_email, health_score, mrr_contribution_cents, currency, recommended_action, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'usd', 'personal_outreach', ?, ?)",
      )
      .run(
        `cc_${px}_${i}`,
        accountId,
        `cus_${px}_${i}`,
        `Payer ${px} ${i}`,
        `payer${i}@${px}.test`,
        20 * mag + i,
        900 * mag * i,
        NOW - 10 * DAY,
        NOW - DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO expiring_card_alerts (id, account_id, stripe_connection_id, stripe_customer_id, customer_email, customer_name, expires_month, expires_year, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        `card_${px}_${i}`,
        accountId,
        `conn_${px}`,
        `cus_card_${px}_${i}`,
        `card${i}@${px}.test`,
        `CardHolder ${px} ${i}`,
        9,
        2026,
        NOW - DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO win_back_sequences (id, account_id, stripe_connection_id, stripe_subscription_id, stripe_customer_id, customer_email, customer_name, plan_name, amount_cents, currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'usd', 'active', ?)",
      )
      .run(
        `wb_${px}_${i}`,
        accountId,
        `conn_${px}`,
        `sub_stripe_${px}_${i}`,
        `cus_${px}_${i}`,
        `payer${i}@${px}.test`,
        `Payer ${px} ${i}`,
        `Plan ${px}`,
        4_000 * mag * i,
        NOW - 20 * DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO alerts (id, account_id, metric, direction, threshold_value, channel, label, enabled, created_at) VALUES (?, ?, 'recovery_rate', 'below', ?, 'email', ?, 1, ?)",
      )
      .run(`al_${px}_${i}`, accountId, 10 * mag + i, `Alert ${px} ${i}`, NOW - DAY);

    sqlite
      .prepare(
        "INSERT INTO api_keys (id, account_id, label, key_hash, scope, created_at) VALUES (?, ?, ?, ?, 'mcp_merchant', ?)",
      )
      .run(`key_${px}_${i}`, accountId, `Key ${px} ${i}`, `hash_${px}_${i}`, NOW - DAY);
    // A connected tool, the first turned off, the key that made it, and an event it was sent.
    sqlite
      .prepare(
        "INSERT INTO api_keys (id, account_id, label, key_hash, scope, created_at) VALUES (?, ?, ?, ?, 'integration', ?)",
      )
      .run(`ikey_${px}_${i}`, accountId, `Tool ${px} ${i}`, `ihash_${px}_${i}`, NOW - DAY);
    sqlite
      .prepare(
        "INSERT INTO integrations (id, account_id, kind, label, sealed_config, created_at, disabled_at) VALUES (?, ?, 'webhook', ?, 'enc', ?, ?)",
      )
      .run(`int_${px}_${i}`, accountId, `${px}${i}.test`, NOW - DAY, i === 1 ? NOW - DAY : null);
    sqlite
      .prepare(
        "INSERT INTO account_events (id, account_id, type, subject_id, occurred_at) VALUES (?, ?, 'payment.failed', ?, ?)",
      )
      .run(`aev_${px}_${i}`, accountId, fpId, NOW - DAY * i);
    sqlite
      .prepare(
        "INSERT INTO event_deliveries (id, account_id, event_id, integration_id, attempts, delivered_at, last_result) VALUES (?, ?, ?, ?, 1, ?, '200')",
      )
      .run(`dlv_${px}_${i}`, accountId, `aev_${px}_${i}`, `int_${px}_${i}`, NOW - DAY * i);

    sqlite
      .prepare(
        "INSERT INTO billing_invoices (id, account_id, period_start, period_end, status, total_cents, currency, idempotency_key, created_at) VALUES (?, ?, ?, ?, 'open', ?, 'usd', ?, ?)",
      )
      .run(
        `inv_${px}_${i}`,
        accountId,
        NOW - 31 * DAY,
        NOW - DAY,
        2_000 * mag * i,
        `idem_${px}_${i}`,
        NOW - DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO billing_line_items (id, account_id, invoice_id, type, amount_cents, fee_cents, currency, recovered_payment_id, credits_line_item_id, stripe_credit_note_id, description, created_at) VALUES (?, ?, ?, ?, ?, ?, 'usd', ?, ?, ?, ?, ?)",
      )
      .run(
        `li_${px}_${i}`,
        accountId,
        `inv_${px}_${i}`,
        // Only the first row has a recovery to bill; a recovery fee must name one (migration 0100). The others are credits, which must name the fee they reverse and cannot be positive.
        i === 1 ? "recovery_fee" : "credit",
        (i === 1 ? 1 : -1) * 1_000 * mag * i,
        200 * mag * i,
        i === 1 ? `rp_${px}_${i}` : null,
        i === 1 ? null : `li_${px}_fee_${i}`,
        i === 1 ? null : `cn_${px}_${i}`,
        `Recovery fee ${px} ${i}`,
        NOW - DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO intelligence_reports (id, account_id, report_month, narrative, generated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(`rep_${px}_${i}`, accountId, `2026-0${i}`, `Narrative for ${px} ${i}`, NOW - DAY);

    sqlite
      .prepare(
        "INSERT INTO audit_runs (id, account_id, run_at, lookback_days, failed_invoices_cents, open_disputes_cents, currency, created_at) VALUES (?, ?, ?, 90, ?, ?, 'usd', ?)",
      )
      .run(`aud_${px}_${i}`, accountId, NOW - 2 * DAY, 7_000 * mag, 3_000 * mag, NOW - 2 * DAY);

    sqlite
      .prepare(
        "INSERT INTO dispute_evidence (id, dispute_id, account_id, field_name, field_value, created_at) VALUES (?, ?, ?, 'product_description', ?, ?)",
      )
      .run(`ev_${px}_${i}`, `dsp_${px}_${i}`, accountId, `Evidence ${px} ${i}`, NOW - DAY);

    sqlite
      .prepare(
        "INSERT INTO dispute_evidence (id, dispute_id, account_id, field_name, field_value, created_at) VALUES (?, ?, ?, 'file_upload', ?, ?)",
      )
      .run(
        `evf_${px}_${i}`,
        `dsp_${px}_${i}`,
        accountId,
        `evidence/${accountId}/dsp_${px}_${i}/receipt-${px}-${i}.pdf`,
        NOW - DAY,
      );

    sqlite
      .prepare(
        "INSERT INTO early_fraud_warnings (id, account_id, stripe_connection_id, stripe_warning_id, stripe_charge_id, fraud_type, actionable, amount_cents, currency, created_at, received_at) VALUES (?, ?, ?, ?, ?, 'unauthorized_use_of_card', 1, ?, 'usd', ?, ?)",
      )
      .run(
        `efw_${px}_${i}`,
        accountId,
        `conn_${px}`,
        `issfr_${px}_${i}`,
        `ch_${px}_${i}`,
        2_500 * mag * i,
        NOW - DAY,
        NOW - DAY,
      );
  }
}

/**
 * The evidence R2 bucket, holding exactly the files the seeded merchants stored: each
 * `file_upload` row's key, plus whatever a test puts. Any other key reads back null, as in R2, so
 * a route that built a key for the wrong merchant, or read one it was not given, finds nothing.
 * Each object's body names its key, so a served file shows whose it is.
 */
export function evidenceBucket(sqlite: () => Database.Database) {
  const put = new Map<string, true>();
  const stored = (key: string) =>
    put.has(key) ||
    sqlite()
      .prepare(
        "SELECT 1 FROM dispute_evidence WHERE field_name = 'file_upload' AND field_value = ?",
      )
      .get(key) !== undefined;
  return {
    put: async (key: string) => void put.set(key, true),
    get: async (key: string) =>
      stored(key)
        ? {
            body: new Response(`file ${key}`).body,
            httpMetadata: { contentType: "application/pdf" },
          }
        : null,
    head: async (key: string) => (stored(key) ? { key } : null),
    delete: async (key: string) => void put.delete(key),
  };
}
