import { AUDIT_QUEUE_NAME, EMAIL_EVENTS_QUEUE_NAME } from "~/lib/queue/constants";
import { getDb } from "~/db";
import { recordEmailEvent } from "~/lib/email/events";
import { errorMessage } from "@dustinedwards/site-runtime/log";

// The one queue consumer, dispatched by queue name. Each queue's retry ceiling is in cloudflare.config.ts.
export async function handleQueueBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  if (batch.queue === EMAIL_EVENTS_QUEUE_NAME) {
    for (const message of batch.messages) {
      try {
        await recordEmailEvent(getDb(env), message.body, new Date());
        message.ack();
      } catch (err) {
        console.error(
          `email event ${message.id} failed (attempt ${message.attempts}), retrying:`,
          errorMessage(err),
        );
        message.retry();
      }
    }
    return;
  }

  if (batch.queue === AUDIT_QUEUE_NAME) {
    // Imported here to keep the audit graph off the email queue and off fetch(), which imports this module.
    const { processMonthlyAuditMessage } = await import("~/lib/audit/monthly.server");
    // The same queue carries the anonymous audit's delayed Stripe grant revoke, told apart by its `kind`.
    const { parseAuditGrantRevokeMessage, processAuditGrantRevokeMessage } =
      await import("~/lib/audit/grant-revoke.server");
    for (const message of batch.messages) {
      const revoke = parseAuditGrantRevokeMessage(message.body);
      const verdict = revoke
        ? await processAuditGrantRevokeMessage(env, revoke, message.attempts)
        : await processMonthlyAuditMessage(env, message.body, message.attempts, new Date());
      if (verdict === "retry") message.retry();
      else message.ack();
    }
    return;
  }

  // Unknown queue: ack so nothing wedges.
  for (const message of batch.messages) {
    message.ack();
  }
}
