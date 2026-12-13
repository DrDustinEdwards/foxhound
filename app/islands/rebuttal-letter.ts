// The rebuttal letter on a page that does not hydrate. The letter is the template from
// lib/marketing/tools/rebuttal.ts, filled with the form. No request leaves the browser.
import { buildRebuttal, type EvidenceGuide } from "../lib/marketing/tools/rebuttal";

function value(el: HTMLElement, name: string): string {
  const field = el.querySelector(`[name="${name}"]`);
  if (field && "value" in field && typeof field.value === "string") return field.value;
  return "";
}

function evidenceItem(item: EvidenceGuide): HTMLLIElement {
  const li = document.createElement("li");
  const field = document.createElement("div");
  field.className = "fh-mono fh-small";
  field.textContent = item.field;
  const label = document.createElement("div");
  label.className = "fh-small fh-medium fh-text";
  label.textContent = `${item.label} · ${item.kind === "file" ? "File" : "Text"}`;
  const hint = document.createElement("p");
  hint.className = "fh-small fh-soft";
  hint.textContent = item.hint;
  li.appendChild(field);
  li.appendChild(label);
  li.appendChild(hint);
  return li;
}

function apply(el: HTMLElement): void {
  const letter = buildRebuttal({
    reason: value(el, "reason"),
    business: value(el, "business"),
    customer: value(el, "customer"),
    amount: value(el, "amount"),
    chargeDate: value(el, "chargeDate"),
    product: value(el, "product"),
    facts: value(el, "facts"),
  });
  const about = el.querySelector("[data-reason-about]");
  if (about) about.textContent = letter.about;
  const help = el.querySelector("[data-facts-help]");
  if (help) help.textContent = letter.factsHelp;
  const body = el.querySelector("[data-letter]");
  if (body) body.textContent = letter.letter;
  const list = el.querySelector("[data-evidence-list]");
  if (list) list.replaceChildren(...letter.evidence.map(evidenceItem));
}

export default function start(el: HTMLElement): void {
  const form = el.querySelector("form");
  form?.addEventListener("submit", (event) => event.preventDefault());
  const run = () => apply(el);
  el.addEventListener("input", run);
  el.addEventListener("change", run);
  run();
}
