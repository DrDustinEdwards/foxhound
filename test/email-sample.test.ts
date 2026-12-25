import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SAMPLE_COMPANY,
  SAMPLE_PRICE,
  exampleMail,
  generateEmailSample,
} from "../app/lib/marketing/email-sample";

const reply = (body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ json: async () => body })),
  );

afterEach(() => vi.unstubAllGlobals());

describe("exampleMail", () => {
  it("writes the visitor's company and price into the stored example", () => {
    const mail = exampleMail("expired", " Basecamp ", "$49.00");
    expect(mail.company).toBe("Basecamp");
    expect(mail.subject).toBe("The card on your Basecamp account has expired");
    expect(mail.parts.join(" ")).toContain("Your $49.00 Basecamp payment");
    expect(mail.parts.filter((part) => part === null)).toHaveLength(1);
    expect(mail.parts.at(-1)).toBe("Thanks,\nBasecamp");
  });

  it("falls back to the sample company and price when either is blank", () => {
    const mail = exampleMail("soft", "  ", "");
    expect(mail.company).toBe(SAMPLE_COMPANY);
    expect(mail.parts.join(" ")).toContain(`${SAMPLE_PRICE} ${SAMPLE_COMPANY}`);
  });
});

describe("generateEmailSample", () => {
  it("turns the update link into the button, after the paragraph that held it", async () => {
    reply({
      subject: "Card declined",
      body: "Hi Sam,\n\nUpdate it here: {{update_url}}\n\nThanks",
    });
    expect(await generateEmailSample("soft")).toEqual({
      company: SAMPLE_COMPANY,
      subject: "Card declined",
      parts: ["Hi Sam,", "Update it here:", null, "Thanks"],
    });
  });

  it("ends with the button when the email names no link", async () => {
    reply({ subject: "Card declined", body: "Hi Sam,\n\nThanks" });
    expect((await generateEmailSample("soft"))?.parts).toEqual(["Hi Sam,", "Thanks", null]);
  });

  it("is null for the route's error and for a failed request", async () => {
    reply({ error: true });
    expect(await generateEmailSample("fraud")).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    expect(await generateEmailSample("fraud")).toBeNull();
  });
});
