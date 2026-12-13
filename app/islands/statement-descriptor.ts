import {
  checkStatementDescriptor,
  descriptorInputFromForm,
  type DescriptorCheck,
} from "../lib/tools/statement-descriptor";

// The descriptor checker on a page that does not hydrate. The server already drew the default
// result. This rewrites it from the fields as they change.
export default function start(el: HTMLElement): void {
  const paint = () => {
    const result = checkStatementDescriptor(
      descriptorInputFromForm(new FormData(el as HTMLFormElement)),
    );
    text(el, "preview", result.preview);
    text(el, "note", result.previewNote);
    const failed = result.checks.filter((c) => !c.pass).length;
    text(
      el,
      "summary",
      result.ok
        ? "Passes the Stripe rules on this line."
        : failed === 1
          ? "Fails 1 Stripe rule on this line."
          : `Fails ${failed} Stripe rules on this line.`,
    );
    const checks = el.querySelector<HTMLElement>("[data-out=checks]");
    if (checks) checks.replaceChildren(...result.checks.map(checkRow));
    const tips = el.querySelector<HTMLElement>("[data-out=tips]");
    if (tips) {
      tips.replaceChildren(
        ...result.tips.map((tip) => {
          const li = document.createElement("li");
          li.textContent = tip;
          return li;
        }),
      );
    }
  };
  el.addEventListener("input", paint);
}

function text(el: HTMLElement, name: string, value: string) {
  const node = el.querySelector(`[data-out=${name}]`);
  if (node) node.textContent = value;
}

function checkRow(check: DescriptorCheck): HTMLLIElement {
  const li = document.createElement("li");
  li.dataset.rule = check.id;
  li.className = "fh-tool-check";
  const status = document.createElement("span");
  status.className = check.pass ? "fh-success fh-small fh-medium" : "fh-error fh-small fh-medium";
  status.textContent = check.pass ? "Pass" : "Fail";
  const body = document.createElement("div");
  const label = document.createElement("div");
  label.className = "fh-small fh-medium fh-text";
  label.textContent = check.label;
  const detail = document.createElement("div");
  detail.className = "fh-small fh-soft";
  detail.textContent = check.detail;
  body.insertAdjacentElement("beforeend", label);
  body.insertAdjacentElement("beforeend", detail);
  li.insertAdjacentElement("beforeend", status);
  li.insertAdjacentElement("beforeend", body);
  return li;
}
