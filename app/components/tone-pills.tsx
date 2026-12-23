import "capsomer/status.css";

// The step chip tells a card retry from an email by shape, a filled dot or an open ring, in the decline type's color (decline-mark.tsx).

export function StepChip({ retry, timing }: { retry: boolean; timing: string }) {
  return (
    <span className="fh-step-chip fh-tiny fh-medium">
      <i data-step={retry ? "retry" : "email"} aria-hidden="true" />
      {retry ? "Retry" : "Email"}
      <span className="fh-mono fh-source fh-regular">{timing}</span>
    </span>
  );
}
