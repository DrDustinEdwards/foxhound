// The statement descriptor checker on a page that does not hydrate. The same report the React
// page renders (lib/marketing/tools/descriptor.ts), written into the server's HTML as the visitor types.
import { fieldValue, watchTool } from "../lib/marketing/tools/form";
import { checkDescriptor, ruleStatusWord } from "../lib/marketing/tools/descriptor";

function apply(el: HTMLElement): void {
  const report = checkDescriptor({
    descriptor: fieldValue(el, "descriptor"),
    prefix: fieldValue(el, "prefix"),
    suffix: fieldValue(el, "suffix"),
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
  watchTool(el, () => apply(el));
}
