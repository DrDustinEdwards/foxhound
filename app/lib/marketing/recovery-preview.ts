import type { FailedPaymentsProps } from "~/components/recovery-dashboard-payments";
import type { PrimaryStatsWindow, RoiColumn } from "~/lib/dashboard/recovery-dashboard";

// The /product/recovery preview data: what the demo's dashboard loader reads for the same panels, cut to the fields they draw.

export interface RecoveryPreview extends FailedPaymentsProps {
  w: FailedPaymentsProps["w"] & PrimaryStatsWindow;
  roi: { thisMonth: RoiColumn; allTime: RoiColumn };
}
