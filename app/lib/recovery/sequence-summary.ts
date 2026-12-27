export interface SequenceStepInput {
  stepNumber: number | null;
  stepType: string;
  scheduledAt: Date;
  executedAt: Date | null;
}

export interface SequenceSummary {
  completedCount: number;
  totalCount: number;
  /** Null when every step has run. */
  nextStep: SequenceStepInput | null;
}

export function summarizeSequence(steps: SequenceStepInput[]): SequenceSummary {
  const sorted = [...steps].sort((a, b) => (a.stepNumber ?? 0) - (b.stepNumber ?? 0));
  return {
    completedCount: sorted.filter((s) => s.executedAt !== null).length,
    totalCount: sorted.length,
    nextStep: sorted.find((s) => s.executedAt === null) ?? null,
  };
}
