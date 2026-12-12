import type { ExtensionContextValue } from "@stripe/ui-extension-sdk/context";
import { Box, ContextView } from "@stripe/ui-extension-sdk/ui";
import type { ReactNode } from "react";

import type { PanelDispute } from "../../../app/lib/stripe-app/panel-types";
import BrandIcon from "../views/brand_icon.svg";
import { BRAND_COLOR } from "../lib/foxhound";
import { Fetched, type FetchedProps } from "./Fetched";
import { LinkGate } from "./LinkPanel";
import { DisputeReview } from "./DisputeReview";
import { DisputeLine } from "./RecoveryLine";

interface Props<T> extends FetchedProps<T> {
  title: string;
}

/** A detail page's Foxhound panel: the link state, then one read about the object the page is open on. */
export function DetailPanel<T>({ context, title, load, children }: Props<T>) {
  return (
    <LinkGate
      context={context}
      frame={(body) => (
        <ContextView title={title} brandColor={BRAND_COLOR} brandIcon={BrandIcon}>
          {body}
        </ContextView>
      )}
      linked={() => (
        <Fetched context={context} load={load}>
          {children}
        </Fetched>
      )}
    />
  );
}

/** A titled list of panel lines, or "None." when it is empty. */
export function Lines<T extends { id: string }>({
  title,
  items,
  line,
}: {
  title: string;
  items: T[];
  line: (item: T) => ReactNode;
}) {
  return (
    <Box css={{ stack: "y", rowGap: "medium" }}>
      <Box css={{ font: "heading" }}>{title}</Box>
      {items.length === 0 ? <Box css={{ color: "secondary" }}>None.</Box> : items.map(line)}
    </Box>
  );
}

/** The disputes section, shared by the customer and payment panels: each line, and its response to review. */
export const Disputes = ({
  context,
  disputes,
}: {
  context: ExtensionContextValue;
  disputes: PanelDispute[];
}) => (
  <Lines
    title="Disputes"
    items={disputes}
    line={(d) => (
      <Box key={d.id} css={{ stack: "y", rowGap: "small" }}>
        <DisputeLine dispute={d} locale={context.userContext.locale} />
        <DisputeReview context={context} dispute={d} />
      </Box>
    )}
  />
);
