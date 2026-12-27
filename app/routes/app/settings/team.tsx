import { useEffect, useRef } from "react";
import { data, useNavigation, useSearchParams } from "react-router";
import { Alert, Banner } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { TextField } from "capsomer/react/field";
import { Pill } from "capsomer/react/status";
import "capsomer/banner.css";

import { DemoForm, useDemoConfirmForm } from "~/lib/demo/use-demo-guard";
import { InlineConfirm } from "capsomer/react/inline-confirm";
import "capsomer/inline-confirm.css";
import { SettingsLayout } from "capsomer/react/settings-row";
import { routerRenderLink } from "capsomer/react/link";
import {
  accountScope,
  createInvite,
  hasOpenInviteForEmail,
  listAccountMembers,
  removeMember,
  isOwner,
} from "~/lib/auth";
import { RATE_LIMIT_INVITE } from "~/lib/http/rate-limit-buckets";
import { isIpWithinRateLimit } from "~/lib/http/rate-limit";
import { getPrimarySenderConnection } from "~/lib/settings/queries.server";
import { isValidReplyToEmail } from "~/lib/settings/reply-to";
import { pendingState, shouldClearInvite, type TeamActionData } from "~/lib/settings/team-page";
import {
  sendTeamInviteEmail,
  teamInviteEmailNotice,
} from "~/lib/settings/team-invite-email.server";

import type { Route } from "./+types/team";
import { noindexMeta } from "~/lib/seo/noindex";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";

export const meta = noindexMeta("Team - Foxhound");

// Scoped to the ACTIVE account. Member removal DELETES the row. The confirming id rides the URL so it works without script.
export async function loader({ context }: Route.LoaderArgs) {
  const { auth, db, accountId } = accountScope(context);
  const { membership } = auth;
  const members = await listAccountMembers(db, accountId);
  const owner = isOwner(membership);
  return {
    isOwner: owner,
    // `removable` is a plain boolean because `~/lib/auth` is a server module; removeMember enforces the same rules again.
    members: members
      .map((m) => ({
        ...m,
        // Your own row names you from the session: the demo's member has no user row.
        ...(m.userId === auth.userId
          ? { userName: m.userName || auth.userName, userEmail: m.userEmail || auth.email }
          : {}),
        isOwnerRole: isOwner(m),
        removable: owner && m.userId !== auth.userId && !isOwner(m),
      }))
      .sort((a, b) => Number(b.isOwnerRole) - Number(a.isOwnerRole)),
  };
}

export async function action({ request, context }: Route.ActionArgs) {
  const {
    env,
    auth: { membership },
    db,
  } = accountScope(context);

  const form = await readForm(request, BODY_MAX_BYTES);
  // No `_action` is an invite.
  const intent = String(form.get("_action") ?? "invite") === "remove" ? "remove" : "invite";

  // Each form reads only its own result: `action` names the form, `memberId` the row.
  if (intent === "remove") {
    const memberId = String(form.get("memberId") ?? "").trim() || null;
    const refuse = (error: string, status: number) =>
      data<TeamActionData>(
        { action: "remove", error, invited: null, inviteUrl: null, memberId },
        { status },
      );

    // The role is checked on the server first.
    if (!isOwner(membership)) {
      return refuse("Only the account owner can remove members.", 403);
    }
    if (!memberId) return refuse("Select a member to remove.", 400);
    // Scoped to the ACTIVE account inside removeMember.
    const result = await removeMember(db, membership.accountId, memberId);
    if (!result.ok) {
      return refuse(
        result.reason === "is_owner"
          ? "The account owner cannot be removed."
          : "That member is not on this account.",
        403,
      );
    }
    return data<TeamActionData>({
      action: "remove",
      error: null,
      invited: null,
      inviteUrl: null,
      memberId,
    });
  }

  const refuse = (error: string, status: number) =>
    data<TeamActionData>(
      { action: "invite", error, invited: null, inviteUrl: null, memberId: null },
      { status },
    );

  if (!isOwner(membership)) {
    return refuse("Only the account owner can invite teammates.", 403);
  }

  // Refusals come before anything is written. The IP limit fails open and is spent on every attempt.
  if (!(await isIpWithinRateLimit(env, request, "invite", RATE_LIMIT_INVITE))) {
    return refuse("Too many requests. Try again later.", 429);
  }
  const email = String(form.get("email") ?? "").trim();
  if (!email) return refuse("Enter an email address to invite.", 400);
  // The address becomes the To of the invite email, so the reply-to server check (no line breaks, no second address) is reused.
  if (!isValidReplyToEmail(email)) return refuse("Invalid email address", 400);
  if (await hasOpenInviteForEmail(db, membership.accountId, email)) {
    return refuse("This email already has a pending or active membership", 409);
  }

  const { token, memberId } = await createInvite(db, membership.accountId, email);
  const url = new URL(request.url);
  const inviteUrl = `${url.origin}/invite/${token}`;
  // When the email did not go, the page says so; the link is shown either way.
  const sent = await sendTeamInviteEmail(env, {
    accountId: membership.accountId,
    to: email,
    accountName: membership.accountName,
    inviteUrl,
    memberId,
    token,
    senderName: (await getPrimarySenderConnection(db, membership.accountId))?.senderName,
    year: new Date().getUTCFullYear(),
  });
  return data<TeamActionData>({
    action: "invite",
    error: null,
    invited: email,
    inviteUrl,
    memberId: null,
    emailStatus: sent.status,
    emailError: teamInviteEmailNotice(sent.status),
  });
}

/** `||` so an empty name falls through. */
function displayName(m: {
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  invitedEmail: string | null;
}): string {
  return (m.userId ? m.userName || m.userEmail : null) || m.invitedEmail || "";
}

// The card is Capsomer's panel by its HTML contract because the React Panel always draws a header band.
export default function Team({ loaderData, actionData }: Route.ComponentProps) {
  const confirmForm = useDemoConfirmForm();
  const navigation = useNavigation();
  // Pending belongs to the form that was sent.
  const pending = pendingState(navigation.state === "idle" ? undefined : navigation.formData);
  const confirmingId = useSearchParams()[0].get("confirm");

  const removeResult = actionData?.action === "remove" ? actionData : null;
  const inviteResult = actionData?.action === "invite" ? actionData : null;

  // Only a successful invite clears the field.
  const inviteForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (shouldClearInvite(actionData)) inviteForm.current?.reset();
  }, [actionData]);

  return (
    <SettingsLayout renderLink={routerRenderLink} title="Team">
      <section className="cap-panel">
        <div className="cap-panel-body">
          {removeResult && !removeResult.error ? (
            <p role="status" className="cap-sr-only">
              Member removed.
            </p>
          ) : null}
          {/* The name breaks anywhere rather than overflowing; actions and pills wrap together, pushed right. */}
          <ul className="fh-team-list" aria-label="Members">
            {loaderData.members.map((m) => {
              const name = displayName(m);
              const confirming = m.removable && confirmingId === m.id;
              return (
                <li key={m.id} className="fh-team-member">
                  <span className="fh-team-name fh-small fh-text">{name}</span>
                  {/* Works without script: the first step is a link to ?confirm=<id>. */}
                  <span className="fh-team-actions">
                    {m.removable ? (
                      <InlineConfirm
                        key={confirming ? "open" : "closed"}
                        form={confirmForm}
                        label="Remove member"
                        labelDetail={" " + name}
                        question={`Remove ${name}?`}
                        confirmLabel="Yes, remove member"
                        openHref={"?confirm=" + m.id}
                        closeHref="?"
                        defaultOpen={confirming}
                        pending={pending.removing === m.id}
                        pendingLabel="Removing..."
                      >
                        <input type="hidden" name="_action" value="remove" />
                        <input type="hidden" name="memberId" value={m.id} />
                      </InlineConfirm>
                    ) : null}
                    <Pill variant={m.isOwnerRole ? "default" : "secondary"}>
                      {m.isOwnerRole ? "Owner" : "Member"}
                    </Pill>
                    {/* A pill only when pending. */}
                    {m.status === "active" ? null : <Pill variant="secondary">Pending</Pill>}
                  </span>
                </li>
              );
            })}
          </ul>

          {loaderData.isOwner ? (
            <DemoForm ref={inviteForm} method="post" className="fh-team-invite">
              <input type="hidden" name="_action" value="invite" />
              <TextField
                id="invite_email"
                label="Invite a team member"
                type="email"
                name="email"
                autoComplete="email"
                placeholder="colleague@company.com"
                required
                showRequired={false}
                error={inviteResult?.error}
                action={
                  <Button type="submit" variant="primary" pending={pending.invite}>
                    {pending.invite ? "Sending..." : "Send invite"}
                  </Button>
                }
              />
              {removeResult?.error ? (
                <div className="fh-mt-3">
                  <Alert tone="crit">{removeResult.error}</Alert>
                </div>
              ) : null}
              {inviteResult?.inviteUrl ? (
                <div className="fh-mt-3">
                  <Banner tone="ok">
                    Invited {inviteResult.invited}. Share this link: {inviteResult.inviteUrl}
                  </Banner>
                </div>
              ) : null}
              {inviteResult && "emailError" in inviteResult && inviteResult.emailError ? (
                <div className="fh-mt-3">
                  <Alert tone="crit">{inviteResult.emailError}</Alert>
                </div>
              ) : null}
            </DemoForm>
          ) : null}
        </div>
      </section>
    </SettingsLayout>
  );
}
