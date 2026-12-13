import { enhance } from "capsomer/behavior/copy";

import { dunningInputFromForm, dunningSequence } from "../lib/tools/dunning-sequence";

// The dunning form on a page that does not hydrate. Email cards rendered by the server are
// reused: text is replaced, and a card past the end of this category is hidden.
export default function start(el: HTMLElement): void {
  enhance();
  const paint = () => {
    const result = dunningSequence(dunningInputFromForm(new FormData(el as HTMLFormElement)));
    const note = el.querySelector("[data-out=note]");
    if (note) {
      note.textContent = `${result.note} Tokens in brackets stay for you to replace. [update link] is the page where the customer enters a card.`;
    }
    const cards = [...el.querySelectorAll<HTMLElement>("[data-email]")];
    result.emails.forEach((email, index) => {
      const card = cards[index];
      if (!card) return;
      card.hidden = false;
      const when = card.querySelector("[data-email-when]");
      if (when) when.textContent = email.when;
      const subject = card.querySelector("[data-email-subject]");
      if (subject) subject.textContent = email.subject;
      const body = card.querySelector<HTMLElement>("[data-email-body]");
      if (body) {
        body.id = `dunning-${email.id}`;
        body.textContent = email.body;
      }
      card.querySelector("button[commandfor]")?.setAttribute("commandfor", `dunning-${email.id}`);
    });
    cards.slice(result.emails.length).forEach((card) => {
      card.hidden = true;
    });
  };
  el.addEventListener("input", paint);
  el.addEventListener("change", paint);
}
