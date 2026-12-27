// The Worker fetch()es the stored value and CSP does not limit it, so only hooks.slack.com is accepted.

export const SLACK_WEBHOOK_PLACEHOLDER = "https://hooks.slack.com/services/...";

export const SLACK_WEBHOOK_ERROR =
  "Enter a Slack webhook URL starting with https://hooks.slack.com/";

export function normalizeSlackWebhookUrl(
  raw: string | null | undefined,
): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) return { ok: true, value: null };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: SLACK_WEBHOOK_ERROR };
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "hooks.slack.com" ||
    url.port !== "" ||
    url.username ||
    url.password
  ) {
    return { ok: false, error: SLACK_WEBHOOK_ERROR };
  }
  return { ok: true, value: trimmed };
}
