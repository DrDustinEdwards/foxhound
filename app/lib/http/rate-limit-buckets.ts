/** The audit OAuth pair, start and callback, per IP. */
export const RATE_LIMIT_AUDIT = { max: 10, windowMs: 60 * 60 * 1000 } as const;
/** Team invite, on `invite:{ip}`. */
export const RATE_LIMIT_INVITE = { max: 5, windowMs: 60 * 60 * 1000 } as const;

/** The unsubscribe page, per IP, on its own bucket. */
export const RATE_LIMIT_UNSUBSCRIBE = { max: 10, windowMs: 60 * 1000 } as const;

/**
 * The admin API's authenticated bucket, keyed on the credential (api_keys row id), not the IP: an agent fans out
 * several calls per turn, yet a runaway loop is capped within a minute.
 */
export const RATE_LIMIT_MCP = { max: 120, windowMs: 60 * 1000 } as const;
/**
 * The merchant MCP endpoint's unauthenticated bucket, keyed on cf-connecting-ip and spent only when authentication
 * FAILS: spending it on success would break a team behind one NAT.
 */
export const RATE_LIMIT_MCP_ANON = { max: 20, windowMs: 60 * 1000 } as const;

/** Approve is per signed-in user, token and revoke per IP. */
export const RATE_LIMIT_OAUTH_APPROVE = { max: 20, windowMs: 60 * 1000 } as const;
export const RATE_LIMIT_OAUTH_TOKEN = { max: 30, windowMs: 60 * 1000 } as const;
/** site-runtime's registrationLimited numbers: per address for every registration, daily overall for allowlisted only. */
export const RATE_LIMIT_OAUTH_REGISTER = { max: 5, windowMs: 60 * 60 * 1000 } as const;
export const RATE_LIMIT_OAUTH_REGISTER_DAILY = { max: 30, windowMs: 24 * 60 * 60 * 1000 } as const;
/** Per IP: an authorize request naming a metadata document makes the Worker fetch it. */
export const RATE_LIMIT_OAUTH_DOCUMENT = { max: 20, windowMs: 60 * 1000 } as const;
export const RATE_LIMIT_OAUTH_REVOKE = { max: 30, windowMs: 60 * 1000 } as const;

/** Pay on /p/:token for a failed one-time payment, per failed payment, closed when the limiter cannot answer: a
 *  customer retrying a declined card stays under it, a link used to test cards does not. */
export const RATE_LIMIT_PAY_ATTEMPT = { max: 10, windowMs: 60 * 60 * 1000 } as const;
/** A daily cap too, so the hourly window cannot be spent repeatedly for as long as the link lives. */
export const RATE_LIMIT_PAY_ATTEMPT_DAILY = { max: 25, windowMs: 24 * 60 * 60 * 1000 } as const;
