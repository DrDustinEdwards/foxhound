import { Button } from "capsomer/react/button";
import { CopyButton } from "capsomer/react/copy";
import { TextField } from "capsomer/react/field";
import { InlineConfirm } from "capsomer/react/inline-confirm";
import { Pill, type Tone } from "capsomer/react/status";
import { useSearchParams } from "react-router";
import "capsomer/copy.css";

import { DemoForm, useDemoConfirmForm } from "~/lib/demo/use-demo-guard";
import { REPLY_TO_EMAIL_MAX_LENGTH } from "~/lib/settings/reply-to";
import {
  SENDER_DOMAIN_UNAVAILABLE,
  type SenderDomainStatus,
  type SenderDomainView,
} from "~/lib/settings/sender-domain";

const STATUS: Record<SenderDomainStatus, { tone: Tone; label: string; text: string }> = {
  pending: {
    tone: "warn",
    label: "Waiting for DNS",
    text: "Add this record where your domain's DNS is managed, then check it. DNS can take up to 72 hours. Until it is found, emails go from Foxhound's address.",
  },
  proven: {
    tone: "warn",
    label: "Record found",
    text: "The record is in your DNS and Amazon SES is confirming it, usually within minutes. Check again soon. Until then, emails go from Foxhound's address.",
  },
  verified: {
    tone: "ok",
    label: "Verified",
    text: "Emails to your customers go from this address. Keep the record in your DNS.",
  },
  lost: {
    tone: "crit",
    label: "Record missing",
    text: "The record is no longer in your DNS, so emails are going from Foxhound's address. Put it back and check it. If it is still not found, remove the address and add it again to get a new record.",
  },
};

const CONFIRM = "sending-address";

/** The merchant's own sending address on /settings/email: added, its one DNS record shown, checked, removed. */
export function SenderDomainCard({
  available,
  domain,
  pending,
  error,
}: {
  available: boolean;
  domain: SenderDomainView | null;
  /** The `_action` in flight, if any. */
  pending: string | null;
  error?: string;
}) {
  const confirmForm = useDemoConfirmForm();
  const confirming = useSearchParams()[0].get("confirm") === CONFIRM;
  const status = domain && STATUS[domain.status];
  return (
    <section className="fh-email-sequence">
      <h2 className="fh-mb-4 fh-semibold fh-text">Your own sending address</h2>
      <div className="cap-panel">
        <div className="cap-panel-body">
          {!available ? (
            <p className="fh-small fh-quiet">{SENDER_DOMAIN_UNAVAILABLE}</p>
          ) : domain && status ? (
            <>
              <p className="fh-mb-3 fh-text">
                <span className="fh-break">{domain.address}</span>{" "}
                <Pill tone={status.tone}>{status.label}</Pill>
              </p>
              <p className="fh-mb-3 fh-tiny fh-quiet">{status.text}</p>
              <dl className="fh-mb-6 fh-small">
                <dt className="fh-quiet">Type</dt>
                <dd className="fh-mb-3 fh-text">TXT</dd>
                <dt className="fh-quiet">Name</dt>
                <dd className="fh-mb-3 fh-text">
                  <code className="fh-break">{domain.recordName}</code>{" "}
                  <CopyButton text={domain.recordName}>Copy name</CopyButton>
                </dd>
                <dt className="fh-quiet">Value</dt>
                <dd className="fh-text">
                  <code className="fh-break">{domain.recordValue}</code>{" "}
                  <CopyButton text={domain.recordValue}>Copy value</CopyButton>
                </dd>
                <dd className="fh-tiny fh-quiet">
                  If your DNS provider refuses a value this long, split it into two quoted parts in
                  the same record.
                </dd>
              </dl>
              <div className="cap-cluster" data-gap="4">
                <DemoForm method="post">
                  <input type="hidden" name="_action" value="domain-check" />
                  <Button type="submit" pending={pending === "domain-check"}>
                    {pending === "domain-check" ? "Checking..." : "Check now"}
                  </Button>
                </DemoForm>
                <InlineConfirm
                  key={confirming ? "open" : "closed"}
                  form={confirmForm}
                  label="Remove"
                  labelDetail={` ${domain.address}`}
                  question="Send from Foxhound's address again?"
                  confirmLabel="Yes, remove"
                  openHref={`?confirm=${CONFIRM}`}
                  closeHref="?"
                  defaultOpen={confirming}
                  pending={pending === "domain-remove"}
                  pendingLabel="Removing..."
                >
                  <input type="hidden" name="_action" value="domain-remove" />
                </InlineConfirm>
              </div>
              {error ? (
                <p role="alert" className="fh-small fh-text">
                  {error}
                </p>
              ) : null}
            </>
          ) : (
            <DemoForm method="post">
              <input type="hidden" name="_action" value="domain-add" />
              <div className="fh-mb-6">
                <TextField
                  announce
                  name="senderAddress"
                  type="email"
                  label="Sending address"
                  help="Emails to your customers go from recovery@send.foxhoundapp.com. To send them from an address at your own domain, enter it here and add one DNS record. The emails themselves do not change."
                  placeholder="billing@yourapp.com"
                  maxLength={REPLY_TO_EMAIL_MAX_LENGTH}
                  error={error}
                />
              </div>
              <Button type="submit" pending={pending === "domain-add"}>
                {pending === "domain-add" ? "Adding..." : "Add address"}
              </Button>
            </DemoForm>
          )}
        </div>
      </div>
    </section>
  );
}
