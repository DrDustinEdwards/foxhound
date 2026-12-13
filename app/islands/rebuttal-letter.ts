import { enhance } from "capsomer/behavior/copy";

import { extraFieldsFor, letterInputFromForm, rebuttalLetter } from "../lib/tools/rebuttal-letter";

// The rebuttal form on a page that does not hydrate. Copy buttons are Capsomer's command buttons.
export default function start(el: HTMLElement): void {
  enhance();
  const paint = () => {
    const input = letterInputFromForm(new FormData(el as HTMLFormElement));
    const result = rebuttalLetter(input);
    const letter = el.querySelector("[data-out=letter]");
    if (letter) letter.textContent = result.letter;
    const list = el.querySelector("[data-out=evidence]");
    if (list) {
      list.replaceChildren(
        ...result.evidence.map((item) => {
          const li = document.createElement("li");
          const code = document.createElement("code");
          code.className = "fh-mono";
          code.textContent = item.field;
          li.insertAdjacentElement("beforeend", code);
          li.insertAdjacentText("beforeend", ` ${item.hint}`);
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
