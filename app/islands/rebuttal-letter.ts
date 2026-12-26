import { enhance } from "capsomer/behavior/copy";

import {
  detailLabel,
  evidenceHint,
  extraFieldsFor,
  fieldsClearedOnReasonChange,
  letterInputFromForm,
  rebuttalLetter,
} from "../lib/tools/rebuttal-letter";

// The rebuttal form on a page that does not hydrate. Copy buttons are Capsomer's command buttons.
export default function start(el: HTMLElement): void {
  enhance();
  let reason = "";
  const paint = () => {
    const form = el as HTMLFormElement;
    const select = form.querySelector('select[name="reason"]');
    const nextReason = select ? String((select as unknown as { value: string }).value) : "";
    for (const name of fieldsClearedOnReasonChange(reason, nextReason)) {
      const field = el.querySelector(`[data-extra="${name}"] input, [data-extra="${name}"] select`);
      if (field) (field as unknown as { value: string }).value = "";
    }
    reason = nextReason;
    const input = letterInputFromForm(new FormData(form));
    const result = rebuttalLetter(input);
    const letter = el.querySelector("[data-out=letter]");
    if (letter) letter.textContent = result.letter;
    const label = el.querySelector("[data-detail-label]");
    if (label) label.textContent = detailLabel(input.reason);
    const list = el.querySelector("[data-out=evidence]");
    if (list) {
      list.replaceChildren(
        ...result.evidence.map((item) => {
          const li = document.createElement("li");
          const code = document.createElement("code");
          code.className = "fh-mono";
          code.textContent = item.field;
          li.insertAdjacentElement("beforeend", code);
          const hint = document.createElement("span");
          hint.textContent = evidenceHint(item);
          li.insertAdjacentElement("beforeend", hint);
          return li;
        }),
      );
    }
    const shown = new Set<string>(extraFieldsFor(input.reason));
    for (const node of el.querySelectorAll<HTMLElement>("[data-extra]")) {
      node.hidden = !shown.has(node.dataset.extra ?? "");
    }
  };
  el.addEventListener("input", paint);
  el.addEventListener("change", paint);
}
