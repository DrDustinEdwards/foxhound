import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { LegalSection } from "capsomer/react/legal-doc";

import { policy } from "~/lib/privacy-policy";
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
  it("make an invoice due in the code's days", () => {
    expect(text).toContain(`due within ${INVOICE_DAYS_UNTIL_DUE} days`);
  });
});

describe("the Privacy Policy covers the Stripe App as well as the company", () => {
  it("names the app, says what each of its permissions is for, and that it acts only on the installing account", () => {
    const privacy = policy.markdown;
    expect(privacy).toContain("Foxhound Stripe App");
    for (const { permission, purpose } of manifest.permissions) {
      expect(privacy).toContain(`${purpose} (\`${permission}\`)`);
    }
    expect(privacy).toContain("only on the Stripe account that installed it");
  });
});
