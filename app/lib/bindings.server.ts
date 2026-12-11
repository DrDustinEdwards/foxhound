// cloudflare.config.ts names its Durable Objects by Worker and export name, which cf types as a bare namespace (a typed
// `cf-worker` entrypoint would make Env depend on workers/app.ts, which depends on Env). These give each its class: the
// old `wrangler types` output, kept in one place.
import type {
  CronLockDurableObject,
  CronTickerDurableObject,
  MoneyWriteDurableObject,
  RateLimiter,
  RateLimiterDurableObject,
} from "../../workers/app";

export const moneyWriterOf = (env: Env) =>
  env.MONEY_WRITER as unknown as DurableObjectNamespace<MoneyWriteDurableObject>;

export const cronLockOf = (env: Env) =>
  env.CRON_LOCK as unknown as DurableObjectNamespace<CronLockDurableObject>;

export const cronTickerOf = (env: Env) =>
  env.CRON_TICKER as unknown as DurableObjectNamespace<CronTickerDurableObject>;

export const rateLimiterOf = (env: Env) =>
  env.RATE_LIMITER as unknown as DurableObjectNamespace<RateLimiterDurableObject>;

export const authRateLimiterOf = (env: Env) =>
  env.AUTH_RATE_LIMITER as unknown as DurableObjectNamespace<RateLimiter>;
