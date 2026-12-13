import type { ReactNode } from "react";
import { Panel } from "capsomer/react/panel";

/** A small Capsomer panel titled by its label, holding one figure and an optional line under it. */
export function StatPanel({
  label,
  value,
  sub,
  valueClassName = "fh-text",
  mono = true,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  valueClassName?: string;
  mono?: boolean;
}) {
  return (
    <Panel size="sm" title={label}>
      <p className={`fh-title fh-bold ${mono ? "fh-mono cap-num " : ""}${valueClassName}`}>
        {value}
      </p>
      {sub ? <p className="fh-mt-2 fh-tiny fh-quiet">{sub}</p> : null}
    </Panel>
  );
}
