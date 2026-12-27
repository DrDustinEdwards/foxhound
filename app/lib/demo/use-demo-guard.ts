import { createElement, useMemo, type ComponentProps } from "react";
import { Form, useRouteLoaderData } from "react-router";
import "capsomer/banner.css";
import "capsomer/read-only-form.css";
import type { FormComponent } from "capsomer/react/plain-form";
import { ReadOnlyForm } from "capsomer/react/read-only-form";

import type { loader as appShellLoader } from "~/layouts/app-shell";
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

// For a part that draws its own form (InlineConfirm's `form`). Memoized per read-only state so the form keeps its
// identity across renders.
export function useDemoConfirmForm(): FormComponent {
  const { readOnly, message } = useDemoGuard();
  return useMemo<FormComponent>(
    () =>
      function DemoConfirmForm(props: ComponentProps<FormComponent>) {
        return createElement(ReadOnlyForm, { ...props, form: Form, readOnly, message });
      },
    [readOnly, message],
  );
}

// A mutating app-shell form, read-only for a demo visitor.
export function DemoForm({
  keepScroll,
  ...props
}: Omit<ComponentProps<typeof ReadOnlyForm>, "form" | "readOnly" | "message"> & {
  keepScroll?: boolean;
}) {
  return createElement(ReadOnlyForm, { ...useDemoGuard({ keepScroll }), ...props });
}
