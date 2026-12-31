import { Button } from "capsomer/react/button";
import { TextField } from "capsomer/react/field";
import { ButtonLink } from "capsomer/react/link";
import { Panel } from "capsomer/react/panel";
import type { ReactNode } from "react";
import { useNavigation } from "react-router";

import { DemoForm } from "~/lib/demo/use-demo-guard";
import { ENDPOINT_MAX_LENGTH } from "~/lib/integrations/endpoint";
import { EVENT_LABELS, offeredEvents } from "~/lib/integrations/events";
import { API_KEY_LABEL_MAX_LENGTH } from "~/lib/settings/api-key-label";

// The forms Settings, Integrations opens above its lists.

export function AddForm({
  title,
  intent,
  submit,
  id,
  children,
}: {
  title: string;
  intent: string;
  submit: string;
  /** The connection it changes, for one that is not new. */
  id?: string;
  children: ReactNode;
}) {
  const navigation = useNavigation();
  const pending = navigation.state !== "idle" && navigation.formData?.get("_action") === intent;
  return (
    <Panel title={title}>
      <DemoForm method="post" className="cap-stack" data-gap="5">
        <input type="hidden" name="_action" value={intent} />
        {id ? <input type="hidden" name="id" value={id} /> : null}
        {children}
        <div className="cap-cluster" data-gap="4">
          <Button type="submit" variant="primary" pending={pending}>
            {submit}
          </Button>
          <ButtonLink to="?" variant="quiet">
            Cancel
          </ButtonLink>
        </div>
      </DemoForm>
    </Panel>
  );
}

/** One box for each event the kind of tool can have, with `chosen` ticked, or every one for a new webhook. */
export function EventBoxes({ kind, chosen }: { kind: string; chosen?: readonly string[] | null }) {
  return (
    <fieldset className="cap-field">
      <legend className="cap-field-label">Events</legend>
      <div className="cap-cluster" data-gap="4">
        {offeredEvents(kind).map((type) => (
          <label key={type} className="cap-check">
            <input
              type="checkbox"
              name="events"
              value={type}
              defaultChecked={chosen?.includes(type) ?? true}
            />{" "}
            {EVENT_LABELS[type]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function WebhookForm({ error }: { error?: string }) {
  return (
    <AddForm title="Add a Webhook" intent="add_webhook" submit="Add webhook">
      <TextField
        announce
        name="url"
        type="url"
        label="Address"
        placeholder="https://example.com/foxhound"
        maxLength={ENDPOINT_MAX_LENGTH}
        autoComplete="off"
        required
        error={error}
      />
      <EventBoxes kind="webhook" />
    </AddForm>
  );
}

export function KeyForm({ error }: { error?: string }) {
  return (
    <AddForm title="New Integration Key" intent="create_key" submit="Create key">
      <TextField
        announce
        name="label"
        type="text"
        label="Name"
        placeholder="e.g. Gorgias"
        maxLength={API_KEY_LABEL_MAX_LENGTH}
        autoComplete="off"
        required
        error={error}
      />
    </AddForm>
  );
}
