// /settings/team's client-side decisions, pure so they test without a browser.

/** `action` says which form it answers. */
export type TeamActionData =
  | { action: "invite"; error: string; invited: null; inviteUrl: null; memberId: null }
  | {
      action: "invite";
      error: null;
      invited: string;
      inviteUrl: string;
      memberId: null;
      /** The line is set when the email did not go. */
      emailStatus: string;
      emailError: string | null;
    }
  | { action: "remove"; error: string; invited: null; inviteUrl: null; memberId: string | null }
  | { action: "remove"; error: null; invited: null; inviteUrl: null; memberId: string };

interface TeamPending {
  invite: boolean;
  removing: string | null;
}

/** Each form reads only its own pending state, so one never shows the other's "Sending". */
export function pendingState(formData: FormData | undefined): TeamPending {
  if (!formData) return { invite: false, removing: null };
  const intent = String(formData.get("_action") ?? "invite");
  if (intent === "remove")
    return { invite: false, removing: String(formData.get("memberId") ?? "") || null };
  return { invite: intent === "invite", removing: null };
}

/** A remove result, or a refused invite, leaves what was typed. */
export function shouldClearInvite(actionData: TeamActionData | undefined): boolean {
  return actionData?.action === "invite" && actionData.error === null;
}
