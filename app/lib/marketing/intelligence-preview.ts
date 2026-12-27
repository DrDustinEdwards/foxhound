import type { PlanPillTone } from "~/lib/intelligence/customer-directory";
import type { PlanRow } from "~/lib/intelligence/dashboard";
import type { HealthScoreBand } from "~/lib/intelligence/health-band";

// Apart from the .server builder so no client module imports it. Plain values: it crosses the loader as JSON.

export interface PreviewCustomerRow {
  id: string;
  name: string;
  planLabel: string;
  planTone: PlanPillTone | null;
  healthScore: number;
  band: HealthScoreBand;
  mrr: string;
}

export interface PreviewBand {
  band: HealthScoreBand;
  customerCount: number;
  mrr: string;
}

export interface IntelligencePreview {
  asOf: string;
  dashboard: {
    mrr: string;
    activeCustomers: string;
    dayOverDay: string;
    dayOverDaySign: -1 | 0 | 1;
    newMrrMtd: string;
    currency: string;
    plans: PlanRow[];
    narrativeMonth: string;
    narrative: string;
  };
  customers: PreviewCustomerRow[];
  bands: PreviewBand[];
}
