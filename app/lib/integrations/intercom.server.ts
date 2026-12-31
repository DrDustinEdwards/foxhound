import { formatDate } from "capsomer/behavior/time";

import { getDb } from "~/db";
import { appOrigin } from "~/lib/app-origin";

import { customerByEmail, OLD_DISPUTES_LINE } from "./customer.server";
import type { PaymentProgress } from "./payment-progress.server";
import { LINE_WIDTH, lineHeight } from "./progress-line";
import { findByExternalId } from "./store.server";

// The inbox card: Intercom posts the conversation a teammate has open, and draws what we answer
// (https://developers.intercom.com/docs/canvas-kit).

const text = (words: string, style = "paragraph") => ({ type: "text", text: words, style });

const link = (id: string, label: string, url: string) => ({
  type: "button",
  id,
  label,
  style: "link",
  action: { type: "url", url },
});

const canvas = (...components: object[]) => ({ canvas: { content: { components } } });

/** The payment being recovered: what failed, its line, and what comes next. */
const recovering = ({ caption, line, note, next }: PaymentProgress) => [
  text(caption, "header"),
  ...(line
    ? [
        {
          type: "image",
          url: line.image,
          width: LINE_WIDTH / 4,
          height: Math.round(lineHeight("soft") / 4),
          // Not `rounded`: Intercom crops the picture to an oval.
          align: "full_width",
        },
      ]
    : []),
  // Intercom writes no times of its own, so the day is in UTC.
  ...(next || note
    ? [
        text(
          next ? `Next: ${next.what} on ${formatDate(next.at, { style: "medium" })}` : note!,
          "muted",
        ),
      ]
    : []),
];

interface InboxRequest {
  workspace_id?: string;
  /** One of these two names, by request. */
  contact?: { email?: string | null };
  customer?: { email?: string | null };
}

export async function intercomCard(env: Env, request: InboxRequest) {
  const db = getDb(env);
  const origin = appOrigin(env);
  const found = await findByExternalId(db, "intercom", request.workspace_id ?? "");
  if (!found)
    return canvas(
      text("This workspace is not connected to Foxhound."),
      link("connect", "Connect it", `${origin}/settings/integrations`),
    );
  const email = (request.contact ?? request.customer)?.email;
  if (!email) return canvas(text("This contact has no email address.", "muted"));
  const { lines } = await customerByEmail(db, found.accountId, origin, email);
  if (lines.length === 0)
    return canvas(
      text(`No failed payment, dispute, or expiring card. ${OLD_DISPUTES_LINE}`, "muted"),
    );
  const open = lines.find(({ progress }) => progress)?.progress;
  return canvas(...(open ? recovering(open) : []), {
    type: "list",
    items: lines.map(({ title, detail, url }, index) => ({
      type: "item",
      id: `line-${index}`,
      title,
      subtitle: detail,
      ...(url ? { action: { type: "url", url } } : {}),
    })),
  });
}
