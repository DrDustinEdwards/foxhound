import { EVENT_LABELS } from "./events";
import type { EventData, OutboundEvent } from "./payload.server";

/** Slack reads these three as markup (https://docs.slack.dev/messaging/formatting-message-text#escaping). */
export const plain = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function lines(data: EventData): string[] {
  const { name, email } = data.customer;
  const who = name && email ? `${name} (${email})` : (name ?? email);
  const facts: unknown[] = [
    data.amount_text,
    data.object === "card" ? cardLine(data) : null,
    data.plan,
    typeof data.reason === "string" ? data.reason.replaceAll("_", " ") : null,
    typeof data.respond_by === "string" && data.status !== "submitted" && !data.resolved_at
      ? `respond by ${data.respond_by.slice(0, 10)}`
      : null,
  ];
  return [who, facts.filter((fact) => typeof fact === "string" && fact !== "").join(" · ")].filter(
    (line): line is string => Boolean(line),
  );
}

function cardLine(data: EventData): string {
  const month = String(data.expires_month).padStart(2, "0");
  const card = [data.brand, data.last4].filter(Boolean).join(" ");
  return [card, `expires ${month}/${String(data.expires_year)}`].filter(Boolean).join(" ");
}

/** One event as a channel message: what happened, who and how much, and the page in Foxhound. */
export function slackMessage(event: OutboundEvent) {
  if (event.type === "test") return { text: "Foxhound is connected to this channel." };
  const title = EVENT_LABELS[event.type];
  const data = event.data as EventData;
  const body = lines(data).map(plain);
  return {
    text: [title, ...body].join(" · "),
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: [`*<${data.url}|${title}>*`, ...body].join("\n"),
        },
      },
    ],
  };
}
