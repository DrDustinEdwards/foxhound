import { getDb } from "~/db";
import { appOrigin } from "~/lib/app-origin";

import { customerByEmail } from "./customer.server";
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
    return canvas(text("No failed payment, dispute, or expiring card.", "muted"));
  return canvas({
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
