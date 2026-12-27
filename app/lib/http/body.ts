// Request bodies are counted as they arrive and refused with 413 past a ceiling (Content-Length can be absent or
// understated). Dispute evidence uploads have their own larger one (routes/app/disputes/detail.action.server.ts).

/** A form or JSON post: the largest field Foxhound takes is 20,000 characters. */
export const BODY_MAX_BYTES = 256 * 1024;

/** A Stripe webhook event: Stripe's largest (an invoice with many lines) is well under this. */
export const WEBHOOK_BODY_MAX_BYTES = 1024 * 1024;
