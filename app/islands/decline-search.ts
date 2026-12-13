// The decline-code search on a page that does not hydrate. Cards stay in the HTML; a query hides
// the ones that do not match. Enter opens the page when one code is left.
import {
  declineJumpHref,
  declineQueryMatches,
  declineSearchBlob,
} from "../lib/marketing/tools/decline-search";

interface Card extends HTMLAnchorElement {
  dataset: DOMStringMap & { code?: string; name?: string; category?: string };
}

function cardsIn(el: HTMLElement): Card[] {
  return [...el.querySelectorAll<Card>("[data-code]")];
}

function queryOf(el: HTMLElement): string {
  return el.querySelector<HTMLInputElement>('[name="q"]')?.value ?? "";
}

function apply(el: HTMLElement): void {
  const query = queryOf(el);
  const cards = cardsIn(el);
  for (const card of cards) {
    const blob = declineSearchBlob(
      card.dataset.code ?? "",
      card.dataset.name ?? "",
      card.dataset.category ?? "",
    );
    card.hidden = !declineQueryMatches(blob, query);
  }
  for (const group of el.querySelectorAll<HTMLElement>("[data-code-group]")) {
    const any = [...group.querySelectorAll<HTMLElement>("[data-code]")].some(
      (card) => !card.hidden,
    );
    group.hidden = !any;
  }
  const visible = cards.filter((card) => !card.hidden).length;
  const empty = el.querySelector<HTMLElement>("[data-search-empty]");
  if (empty) empty.hidden = query.trim().length === 0 || visible > 0;
  const count = el.querySelector("[data-search-count]");
  if (count) {
    count.textContent =
      query.trim().length === 0 ? "" : `Showing ${visible} of ${cards.length} codes`;
  }
  const jump = el.querySelector("[data-search-jump]");
  const href = jumpHref(el);
  if (jump) {
    jump.textContent = href ? "Press Enter to open it." : "";
    if (jump instanceof HTMLElement) jump.hidden = href == null;
  }
}

function jumpHref(el: HTMLElement): string | null {
  const matches = cardsIn(el)
    .filter((card) => !card.hidden)
    .map((card) => ({
      code: card.dataset.code ?? "",
      displayName: card.dataset.name ?? "",
      categoryLabel: card.dataset.category ?? "",
      href: card.getAttribute("href") ?? "",
    }));
  return declineJumpHref(matches, queryOf(el));
}

export default function start(el: HTMLElement): void {
  const form = el.querySelector("form");
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    apply(el);
    const href = jumpHref(el);
    if (href) window.location.assign(href);
  });
  el.addEventListener("input", () => apply(el));
  apply(el);
}
