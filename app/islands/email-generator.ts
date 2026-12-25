// An island (devkit ./islands): the home page's sample email (components/email-samples.tsx) on a page that does not
// hydrate. Picking a decline type or typing a company and price redraws the stored example; the button asks for one
// written by AI. Every write is textContent: typed and generated text is never markup.
import {
  EXAMPLE_NOTE,
  exampleMail,
  FAILED_NOTE,
  GENERATED_NOTE,
  generateEmailSample,
  isEmailCategory,
  type SampleMail,
  WRITING_NOTE,
} from "../lib/marketing/email-sample";
import { botCheckToken } from "../lib/marketing/email-sample-check";

export default function start(el: HTMLElement): void {
  const form = el.querySelector("form");
  const part = (name: string) => el.querySelector<HTMLElement>(`[data-mail="${name}"]`);
  const body = part("body");
  const button = part("generate");
  if (!form || !body || !button) return;

  const text = (name: string, value: string) => {
    const node = part(name);
    if (node) node.textContent = value;
  };
  // Replays the body's fade (two keyframes of one look, swapped): for a new type or a new AI email, never a keystroke.
  const fade = () => body.toggleAttribute("data-flip");
  const draw = (mail: SampleMail, note: string) => {
    text("initial", mail.company.charAt(0).toUpperCase());
    text("from", `${mail.company} Billing`);
    text("subject", mail.subject);
    body.replaceChildren(
      ...mail.parts.map((p) => {
        const node = document.createElement(p === null ? "span" : "p");
        if (p === null) node.className = "fh-mail-button fh-small fh-semibold";
        node.textContent = p ?? body.dataset.button ?? "";
        return node;
      }),
    );
    text("note", note);
  };
  const chosen = () => {
    const data = new FormData(form);
    const type = data.get("decline-type");
    return {
      type: isEmailCategory(type) ? type : "soft",
      company: String(data.get("company") ?? ""),
      price: String(data.get("price") ?? ""),
    } as const;
  };

  // A newer request wins: a slower earlier answer, or one the visitor has since typed past, is dropped.
  let call = 0;
  let shown: string = chosen().type;
  form.addEventListener("input", () => {
    call++;
    button.removeAttribute("aria-busy");
    const { type, company, price } = chosen();
    if (type !== shown) fade();
    shown = type;
    draw(exampleMail(type, company, price), EXAMPLE_NOTE);
  });
  form.addEventListener("submit", (e) => e.preventDefault());
  button.addEventListener("click", () => {
    if (button.getAttribute("aria-busy") === "true") return;
    const mine = ++call;
    button.setAttribute("aria-busy", "true");
    text("note", WRITING_NOTE);
    const { type, company, price } = chosen();
    void botCheckToken(part("check"), el.dataset.botCheck)
      .then((token) => generateEmailSample(type, company, price, token))
      .then((mail) => {
        if (mine !== call) return;
        button.removeAttribute("aria-busy");
        if (mail) {
          fade();
          draw(mail, GENERATED_NOTE);
        } else text("note", FAILED_NOTE);
      });
  });
}
