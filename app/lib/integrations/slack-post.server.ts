import { timedFetch } from "@dustinedwards/site-runtime/http";

import type { ForSlack } from "./slack-subject.server";

// Writes in a Slack channel as Foxhound's bot. The channel's webhook (deliver.server.ts) can only add a message, never
// redraw one, so it is what is left where the bot may not post.

/** What Slack says of a token whose app was removed. */
export const SLACK_ENDED = ["account_inactive", "invalid_auth", "token_revoked"];

/** The bot may not post here: a private channel it was not invited to, or a token from before it asked to post. */
const NOT_ALLOWED = [
  "channel_not_found",
  "not_in_channel",
  "missing_scope",
  "restricted_action",
  "no_permission",
];

/** The message is gone, or can no longer be changed. */
const NOT_REDRAWN = ["message_not_found", "cant_update_message", "edit_window_closed"];

export interface SlackPost {
  ok: boolean;
  gone: boolean;
  result: string;
  /** The message written or redrawn. */
  ref?: string;
}

async function call(token: string, method: string, body: object) {
  const response = await timedFetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) return { ok: false, error: String(response.status) };
  return (await response.json()) as { ok: boolean; error?: string; ts?: string };
}

/** Redraws `ref`, or writes a new message. Null when the channel's webhook has to do it. */
export async function postToSlack(
  token: string,
  channel: string,
  { message: { reply, ...message }, ref, burst }: ForSlack,
): Promise<SlackPost | null> {
  const refused = (error = "refused") => ({
    ok: false,
    gone: [...SLACK_ENDED, "is_archived"].includes(error),
    result: error,
  });
  if (ref) {
    const redrawn = await call(token, "chat.update", { channel, ts: ref, ...message });
    if (redrawn.ok) {
      const said = reply
        ? await call(token, "chat.postMessage", {
            channel,
            thread_ts: ref,
            reply_broadcast: true,
            text: reply,
          })
        : redrawn;
      return said.ok ? { ok: true, gone: false, result: "200", ref } : refused(said.error);
    }
    if (![...NOT_REDRAWN, ...NOT_ALLOWED].includes(redrawn.error ?? ""))
      return refused(redrawn.error);
    // Somebody deleted it, or took the bot out. A step is no reason to write it again. An outcome is, and so is one
    // more payment in a burst.
    if (!reply && !burst) return { ok: true, gone: false, result: "200" };
  }
  const written = await call(token, "chat.postMessage", {
    channel,
    unfurl_links: false,
    ...message,
  });
  if (written.ok) return { ok: true, gone: false, result: "200", ref: written.ts };
  return NOT_ALLOWED.includes(written.error ?? "") ? null : refused(written.error);
}
