/* global ZAFClient */
(() => {
  "use strict";

  const card = document.getElementById("card");
  const client = ZAFClient.init();

  // Zendesk's frame is as tall as the app asks. The card grows with its content and as a narrower panel wraps it.
  new ResizeObserver(() => {
    client.invoke("resize", { width: "100%", height: `${Math.ceil(card.offsetHeight)}px` });
  }).observe(card);

  const show = (...nodes) => card.replaceChildren(...nodes);

  /** One payment, dispute, or card. Its words came from Stripe and Foxhound, so they are only ever text. */
  function line({ title, detail, url, progress }) {
    const item = document.createElement("li");
    const name = document.createElement(url ? "a" : "span");
    name.textContent = title;
    if (url) Object.assign(name, { href: url, target: "_blank", rel: "noopener" });
    const more = document.createElement("small");
    more.textContent = detail;
    item.append(name, more);
    if (progress) item.append(...steps(progress));
    return item;
  }

  /** The payment's line of card retries and emails, with what comes next under it. */
  function steps({ caption, line: drawn, note, next }) {
    const words = document.createElement("small");
    const day =
      next && new Date(next.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    words.textContent = [caption, next ? `Next: ${next.what} ${day}` : note]
      .filter(Boolean)
      .join(". ");
    if (!drawn) return [words];
    const picture = document.createElement("img");
    Object.assign(picture, { src: drawn.image, alt: drawn.words, width: 1280, height: 370 });
    return [picture, words];
  }

  /** Which lookup is the newest, so a slow answer about the last requester never replaces the next one's. */
  let latest = 0;

  async function load() {
    const mine = ++latest;
    let nodes;
    try {
      const { "ticket.requester": requester } = await client.get("ticket.requester");
      if (!requester?.email) {
        nodes = ["This requester has no email address."];
      } else {
        // Zendesk's proxy puts the key in, so it never reaches the browser.
        const { lines } = await client.request({
          url: `https://foxhoundapp.com/api/v1/customers?email=${encodeURIComponent(requester.email)}`,
          headers: { Authorization: "Bearer {{setting.key}}" },
          secure: true,
          type: "GET",
          dataType: "json",
        });
        const list = document.createElement("ul");
        list.append(...lines.map(line));
        nodes = [lines.length ? list : "No failed payment, dispute, or expiring card."];
      }
    } catch (error) {
      nodes = [
        error?.status === 401
          ? "Foxhound did not accept the key. An admin can paste a new one in this app's settings."
          : "Foxhound did not answer. Reload the apps to try again.",
      ];
    }
    if (mine === latest) show(...nodes);
  }

  client.on("ticket.requester.email.changed", load);
  client.on("ticket.requester.id.changed", load);
  void load();
})();
