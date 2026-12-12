import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { LegalSection } from "capsomer/react/legal-doc";

import { PRIVACY_COLLECTION } from "~/components/legal/privacy-collection";
import { TERMS_USE } from "~/components/legal/terms-use";
import { INVOICE_DAYS_UNTIL_DUE } from "~/lib/constants";
import manifest from "../stripe-app/stripe-app.json";

const textOf = (sections: LegalSection[]) =>
  renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      ...sections.map((s) => createElement(Fragment, { key: s.id }, s.body)),
    ),
  )
    .replace(/\s+/g, " ")
    .replaceAll("&#x27;", "'");

const text = textOf(TERMS_USE);

describe("the Terms' billing sections match the billing code", () => {
  it("invoice in each result's own currency, not in US dollars only, due in the code's days", () => {
    expect(text).toContain("one invoice per currency");
    expect(text).not.toContain("All payments shall be in US dollars");
    expect(text).toContain(`due within ${INVOICE_DAYS_UNTIL_DUE} days`);
  });

  it("promise the credit for a refunded or charged-back recovery, and no subscription", () => {
    expect(text).toContain("refunded or charged back, we credit that fee");
    expect(text).not.toContain("automatically renew");
    expect(text).not.toContain("All purchases are non-refundable");
  });
});

describe("the Privacy Policy covers the Stripe App as well as the company", () => {
  it("names the app, says what each of its permissions is for, and that it acts only on the installing account", () => {
    const privacy = textOf(PRIVACY_COLLECTION);
    expect(privacy).toContain("Foxhound Stripe App");
    for (const { permission, purpose } of manifest.permissions) {
      expect(privacy).toContain(`${purpose} (<code>${permission}</code>)`);
    }
    expect(privacy).toContain("only on the Stripe account that installed it");
  });
});
