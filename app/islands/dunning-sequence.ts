// The dunning sequence on a page that does not hydrate. Emails come from
// lib/marketing/tools/dunning.ts. No request leaves the browser.
import { dunningSequence } from "../lib/marketing/tools/dunning";
import { fieldValue, watchTool } from "../lib/marketing/tools/form";

function apply(el: HTMLElement): void {
  const sequence = dunningSequence({
    company: fieldValue(el, "company"),
    tone: fieldValue(el, "tone"),
    category: fieldValue(el, "category"),
  });
  const intro = el.querySelector("[data-dunning-intro]");
  if (intro) intro.textContent = sequence.intro;
  for (let index = 0; index < 3; index += 1) {
    const slot = el.querySelector<HTMLElement>(`[data-dunning-slot="${index}"]`);
    const email = sequence.emails[index];
    if (!slot) continue;
    slot.hidden = email == null;
    const label = slot.querySelector("[data-dunning-label]");
    if (label && email) label.textContent = email.label;
    const body = slot.querySelector("[data-dunning-body]");
    if (body) body.textContent = email?.text ?? "";
  }
}

export default function start(el: HTMLElement): void {
  watchTool(el, () => apply(el));
}
