import {
  declineQueryMatches,
  declineSearchStatus,
  exactDeclineCode,
} from "../lib/tools/decline-search";

// The /decline-codes filter on a page that does not hydrate. Cards carry their search text in
// data-search, including the underscore code and the hyphen form.
export default function start(el: HTMLElement): void {
  const input = el.querySelector<HTMLInputElement>('input[name="q"]');
  const status = el.querySelector("[data-search-status]");
  const empty = el.querySelector<HTMLElement>("[data-search-empty]");
  const cards = [...el.querySelectorAll<HTMLAnchorElement>("a[data-search]")];
  const groups = [...el.querySelectorAll<HTMLElement>("[data-code-group]")];
  const paint = () => {
    const query = input?.value ?? "";
    let shown = 0;
    for (const card of cards) {
      const match = declineQueryMatches(card.dataset.search ?? "", query);
      card.hidden = !match;
      if (match) shown += 1;
    }
    for (const group of groups) {
      const any = [...group.querySelectorAll<HTMLAnchorElement>("a[data-search]")].some(
        (card) => !card.hidden,
      );
      group.hidden = !any;
    }
    if (status) status.textContent = declineSearchStatus(query, shown, cards.length);
    if (empty) empty.hidden = shown > 0;
  };
  input?.addEventListener("input", paint);
  el.querySelector("form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = input?.value ?? "";
    if (!query.trim()) return;
    const exact = exactDeclineCode(
      query,
      cards.map((card) => card.dataset.code ?? ""),
    );
    const visible = cards.filter((card) => !card.hidden);
    const target = exact
      ? cards.find((card) => card.dataset.code === exact)
      : visible.length === 1
        ? visible[0]
        : null;
    if (target) window.location.assign(target.href);
  });
}
