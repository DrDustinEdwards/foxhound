// The statement descriptor checker on a page that does not hydrate. The same report the React
// page renders (lib/marketing/tools/descriptor.ts), written into the server's HTML as the visitor types.
import { checkDescriptor, ruleStatusWord } from "../lib/marketing/tools/descriptor";

function read(el: HTMLElement, name: string): string {
  return el.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? "";
}

function apply(el: HTMLElement): void {
  const report = checkDescriptor({
    descriptor: read(el, "descriptor"),
    prefix: read(el, "prefix"),
    suffix: read(el, "suffix"),
  });
  const line = el.querySelector("[data-statement-line]");
  if (line) line.textContent = report.preview;
  const note = el.querySelector("[data-statement-note]");
  if (note) note.textContent = report.previewNote;
  const summary = el.querySelector("[data-rule-summary]");
  if (summary) summary.textContent = report.summary;
  for (const rule of report.rules) {
    const row = el.querySelector<HTMLElement>(`[data-rule="${rule.id}"]`);
    if (!row) continue;
    row.dataset.status = rule.status;
    const status = row.querySelector("[data-rule-status]");
    if (status) status.textContent = ruleStatusWord(rule.status);
    const detail = row.querySelector("[data-rule-detail]");
    if (detail) detail.textContent = rule.detail;
  }
  const tips = el.querySelector("[data-tips]");
  if (tips) {
    tips.replaceChildren(
      ...report.tips.map((tip) => {
        const item = document.createElement("li");
        item.textContent = tip;
        return item;
      }),
    );
  }
}

export default function start(el: HTMLElement): void {
  const form = el.querySelector("form");
  form?.addEventListener("submit", (event) => event.preventDefault());
  const run = () => apply(el);
  el.addEventListener("input", run);
  el.addEventListener("change", run);
  run();
}
