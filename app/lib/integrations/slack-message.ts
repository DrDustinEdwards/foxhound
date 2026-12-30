import { humanize } from "@drdustinedwards/site-helpers/text";

import { humanizeDisputeReason, isDisputeResolved } from "~/lib/disputes/labels";

import type { EventType, PROGRESS } from "./events";
import type { EventData, OutboundEvent } from "./payload.server";
import type { PaymentProgress } from "./payment-progress.server";
import { linePath, type Stop } from "./progress-line";

/** Slack reads these three as markup (https://docs.slack.dev/messaging/formatting-message-text#escaping). */
export const plain = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** `words`, then a time each reader sees in their own time zone. Slack writes "Tomorrow" where the date comes first in
 *  its tag, so the words are inside it. */
function when(words: string, at: Date): string {
  const utc = `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `<!date^${Math.floor(at.getTime() / 1000)}^${words} {date_short_pretty} at {time}|${words} ${utc}>`;
}

/** What a message says, before it is laid out. All of it is already Slack markup. */
interface Told {
  title: string;
  who: string;
  /** A date to act by, under the heading. */
  due?: string | null;
  note: string | null;
  /** What goes under the heading. */
  detail: object[];
}

interface Line {
  image: string;
  words: string;
  caption: string;
}

/** A heading, what it is about, and a button to its page. */
export const headed = (title: string, body: string, url?: string) => ({
  type: "section",
  text: { type: "mrkdwn", text: [`*${title}*`, body].filter(Boolean).join("\n") },
  ...(url
    ? {
        accessory: {
          type: "button",
          action_id: "open",
          text: { type: "plain_text", text: "Open in Foxhound" },
          url,
        },
      }
    : {}),
});

/** The line's picture, then the note under it. */
const drawn = (line: Line | null, note: string | null) => [
  ...(line
    ? [
        {
          type: "image",
          image_url: line.image,
          alt_text: line.words,
          title: { type: "plain_text", text: line.caption },
        },
      ]
    : []),
  ...(note ? [{ type: "context", elements: [{ type: "mrkdwn", text: note }] }] : []),
];

/** Where the payment stands, under its line. */
function progressNote({ next, note }: PaymentProgress): string | null {
  if (!next) return note && plain(note);
  const words = `Next: ${next.what}`;
  return next.at.getTime() > Date.now() ? when(words, next.at) : `${words} within the hour`;
}

/** The payment's line with its caption, or its caption alone where no step is planned. */
export function progressBlocks(progress: PaymentProgress) {
  const { caption, line } = progress;
  const note = progressNote(progress);
  return line
    ? drawn({ ...line, caption }, note)
    : drawn(null, [plain(caption), note].filter(Boolean).join(". "));
}

const PAYMENT_TITLES: Record<string, string> = {
  failed_unrecovered: "payment not recovered",
  cancelled: "recovery stopped",
};

const DISPUTE_TITLES: Record<string, string> = {
  submitted: "dispute response submitted",
  resolved_won: "dispute won",
  resolved_lost: "dispute lost",
  inquiry_closed: "inquiry closed",
};

function disputeLine(data: EventData): Line | null {
  if (data.status === "inquiry_closed") return null;
  const over = isDisputeResolved(String(data.status));
  const won = data.status === "resolved_won";
  const submitted = data.status === "submitted" || Boolean(data.submitted_at);
  const end: Stop = over
    ? { mark: won ? "won" : "lost", reached: true, label: won ? "Won" : "Lost" }
    : { mark: "email", reached: false, label: "Decided" };
  const stops: Stop[] = [
    { mark: "point", reached: true, label: "Opened" },
    // Closed without a response: the line has no such stop.
    ...(over && !submitted
      ? []
      : [
          {
            mark: submitted ? "point" : "email",
            reached: submitted,
            label: "Submitted",
          } as Stop,
        ]),
    end,
  ];
  return {
    image: new URL(linePath("dispute", stops), data.url).href,
    words: `Done: ${stops
      .filter((stop) => stop.reached)
      .map((stop) => stop.label.toLowerCase())
      .join(", ")}.`,
    caption: humanizeDisputeReason(data.reason as string | null),
  };
}

function disputeDue(data: EventData): string | null {
  if (data.status === "submitted" || isDisputeResolved(String(data.status))) return null;
  return typeof data.respond_by === "string" ? when("Respond by", new Date(data.respond_by)) : null;
}

function tell(data: EventData, progress: PaymentProgress | null): Told {
  const amount = typeof data.amount_text === "string" ? data.amount_text : "";
  // A name, or an address for want of one: a channel is read by more people than Foxhound is.
  const who = [data.customer.name ?? data.customer.email, data.plan]
    .filter((fact): fact is string => typeof fact === "string" && fact !== "")
    .map(plain)
    .join(", ");
  switch (data.object) {
    case "payment": {
      const paid = data.recovered as { amount_text: string } | null;
      const title = paid
        ? `${paid.amount_text}${paid.amount_text === amount ? "" : ` of ${amount}`} recovered`
        : `${amount} ${PAYMENT_TITLES[String(data.status)] ?? "payment failed"}`;
      return {
        title,
        who,
        note: progress && progressNote(progress),
        detail: progress ? progressBlocks(progress) : [],
      };
    }
    case "dispute": {
      const title = `${amount} ${DISPUTE_TITLES[String(data.status)] ?? "dispute opened"}`;
      const due = disputeDue(data);
      const note = data.status === "submitted" ? "Waiting for the bank's decision" : null;
      return { title, who, due, note: due ?? note, detail: drawn(disputeLine(data), note) };
    }
    case "card": {
      const month = String(data.expires_month).padStart(2, "0");
      const card = [humanize(String(data.brand ?? "card")), data.last4].filter(Boolean).join(" ");
      const note = plain(`${card}, expires ${month}/${String(data.expires_year)}`);
      return { title: "Card about to expire", who, note, detail: drawn(null, note) };
    }
    case "win_back": {
      const note = amount && `${amount} subscription`;
      return { title: "Customer won back", who, note, detail: drawn(null, note) };
    }
  }
}

/** Slack's own word for a message: `reply` goes under one that is redrawn, because a redrawn message notifies nobody. */
export interface SlackMessage {
  text: string;
  blocks?: object[];
  reply?: string;
}

/** What is said under the message too, for the whole channel. The rest only redraw it: a team that is told the same bad
 *  news twice mutes the channel. */
const SAID: (EventType | typeof PROGRESS)[] = [
  "payment.recovered",
  "dispute.due_soon",
  "dispute.won",
  "dispute.lost",
];

/** An event as its subject's message, drawn as the subject stands now. */
export function slackMessage(
  event: OutboundEvent,
  progress: PaymentProgress | null = null,
): SlackMessage {
  if (event.type === "test")
    return {
      text: "Foxhound is connected to this channel. Type `/foxhound` to see failed payments and open disputes.",
    };
  const data = event.data as EventData;
  const { title, who, due, note, detail } = tell(data, progress);
  return {
    // What a notification shows.
    text: [title, who].filter(Boolean).join(": "),
    blocks: [headed(title, [who, due].filter(Boolean).join("\n"), data.url), ...detail],
    reply: SAID.includes(event.type)
      ? [title.replace(/ opened$/, ""), note].filter(Boolean).join(". ")
      : undefined,
  };
}
