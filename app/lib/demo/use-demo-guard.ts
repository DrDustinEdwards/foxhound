import { createElement, useMemo, type ComponentProps, type ReactNode } from "react";
import { Form, useRouteLoaderData } from "react-router";
import "capsomer/banner.css";
import "capsomer/read-only-form.css";
import type { FormComponent } from "capsomer/react/plain-form";
import { ReadOnlyForm } from "capsomer/react/read-only-form";

import type { loader as appShellLoader } from "~/layouts/app-shell";
import { FORM_ACCOUNT_FIELD } from "~/lib/auth/roles";
import { DEMO_READ_ONLY_MESSAGE } from "~/lib/demo/constants";

// preventScrollReset, for a form that saves as it is changed.
const KeepScrollForm: FormComponent = (props) =>
  createElement(Form, { ...props, preventScrollReset: true });

// The props every mutating app-shell form gives Capsomer's ReadOnlyForm. Not the security boundary: a post without
// script still reaches demoBlocksMethod in app/lib/auth/guards.ts, which refuses it with a 405.
export function useDemoGuard({ keepScroll = false }: { keepScroll?: boolean } = {}) {
  const shell = useRouteLoaderData<typeof appShellLoader>("app-shell");
  return {
    form: keepScroll ? KeepScrollForm : Form,
    readOnly: Boolean(shell?.isDemo),
    message: DEMO_READ_ONLY_MESSAGE,
  };
}

const useActiveAccount = () =>
  useRouteLoaderData<typeof appShellLoader>("app-shell")?.activeAccountId;

/** Names the account a form was drawn for, which accountPost checks. */
export function FormAccount(): ReactNode {
  const accountId = useActiveAccount();
  return accountId
    ? createElement("input", { type: "hidden", name: FORM_ACCOUNT_FIELD, value: accountId })
    : null;
}

// For a part that draws its own form (InlineConfirm's `form`). Memoized per read-only state so the form keeps its
// identity across renders.
export function useDemoConfirmForm(): FormComponent {
  const { readOnly, message } = useDemoGuard();
  return useMemo<FormComponent>(
    () =>
      function DemoConfirmForm({ children, ...props }: ComponentProps<FormComponent>) {
        return createElement(
          ReadOnlyForm,
          { ...props, form: Form, readOnly, message },
          createElement(FormAccount),
          children,
        );
      },
    [readOnly, message],
  );
}

// A mutating app-shell form, read-only for a demo visitor. Keyed by account, so another account's page never keeps what
// was typed for the last one.
export function DemoForm({
  keepScroll,
  children,
  ...props
}: Omit<ComponentProps<typeof ReadOnlyForm>, "form" | "readOnly" | "message"> & {
  keepScroll?: boolean;
}) {
  return createElement(
    ReadOnlyForm,
    { key: useActiveAccount(), ...useDemoGuard({ keepScroll }), ...props },
    createElement(FormAccount),
    children,
  );
}
