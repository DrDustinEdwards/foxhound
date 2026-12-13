// Statement descriptor checks for the public tool. Rules follow Stripe's statement descriptor
// guide (https://docs.stripe.com/get-started/account/statement-descriptors): Latin characters,
// 5 to 22 for a complete descriptor, at least one letter, none of < > \ ' " *, a shortened
// prefix of 2 to 10, and room for a suffix after the asterisk and space Stripe inserts.
// The check runs on the text the visitor typed. Nothing is sent anywhere.

export const STATEMENT_MIN = 5;
export const STATEMENT_MAX = 22;
export const PREFIX_MIN = 2;
export const PREFIX_MAX = 10;
/** Stripe joins a prefix and a suffix with an asterisk and a space, as in RUNCLUB* OCT MARATHON. */
export const DESCRIPTOR_SEPARATOR = "* ";

const BANNED = new Set(["<", ">", "\\", "'", '"', "*"]);

// A descriptor that is only these words fails Stripe's "more than a single common term" rule.
const COMMON_TERMS = new Set([
  "payment",
  "payments",
  "online",
  "order",
  "purchase",
  "charge",
  "invoice",
  "subscription",
  "billing",
  "checkout",
  "store",
  "shop",
  "web",
  "website",
  "card",
  "visa",
  "mastercard",
  "amex",
  "paypal",
  "stripe",
  "http",
  "https",
  "www",
  "com",
]);

export type RuleStatus = "pass" | "fail" | "pending";

export type DescriptorGroup = "descriptor" | "prefix" | "suffix";

export interface DescriptorRule {
  id: string;
  group: DescriptorGroup;
  label: string;
  detail: string;
  status: RuleStatus;
}

export interface DescriptorInput {
  descriptor: string;
  prefix: string;
  suffix: string;
}

export interface DescriptorReport {
  preview: string;
  previewNote: string;
  summary: string;
  rules: DescriptorRule[];
  tips: string[];
}

export const RULE_GROUPS: { id: DescriptorGroup; title: string }[] = [
  { id: "descriptor", title: "Statement descriptor" },
  { id: "prefix", title: "Shortened prefix" },
  { id: "suffix", title: "Dynamic suffix" },
];

export function ruleStatusWord(status: RuleStatus): string {
  if (status === "pass") return "Pass";
  if (status === "fail") return "Fail";
  return "Not checked";
}

export function suffixRoom(prefixLength: number): number {
  return STATEMENT_MAX - prefixLength - DESCRIPTOR_SEPARATOR.length;
}

interface Scan {
  length: number;
  letters: number;
  banned: string[];
  unsupported: string[];
  accented: boolean;
}

function scan(value: string): Scan {
  const banned: string[] = [];
  const unsupported: string[] = [];
  let letters = 0;
  let length = 0;
  let accented = false;
  for (const ch of value) {
    length += 1;
    if (BANNED.has(ch)) {
      banned.push(ch);
      continue;
    }
    if (/\p{Script=Latin}/u.test(ch)) {
      letters += 1;
      if ((ch.codePointAt(0) ?? 0) > 127) accented = true;
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 48 && code <= 57) || code === 32 || (code >= 33 && code <= 126)) continue;
    unsupported.push(ch);
  }
  return { length, letters, banned, unsupported, accented };
}

function listed(chars: string[]): string {
  return [...new Set(chars)].join(" ");
}

function words(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

function onlyCommonTerms(value: string): boolean {
  const list = words(value);
  return list.length > 0 && list.every((word) => COMMON_TERMS.has(word));
}

function looksLikeUrl(value: string): boolean {
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(value.trim());
}

function pending(
  id: string,
  group: DescriptorGroup,
  label: string,
  detail: string,
): DescriptorRule {
  return { id, group, label, detail, status: "pending" };
}

function judged(
  id: string,
  group: DescriptorGroup,
  label: string,
  ok: boolean,
  pass: string,
  fail: string,
): DescriptorRule {
  return { id, group, label, status: ok ? "pass" : "fail", detail: ok ? pass : fail };
}

function characterRules(
  idPrefix: string,
  group: DescriptorGroup,
  value: string,
  emptyDetail: string,
): DescriptorRule[] {
  const latinLabel = "Latin characters only";
  const letterLabel = "At least one letter";
  const bannedLabel = "No < > \\ ' \" or *";
  if (value.length === 0) {
    return [
      pending(`${idPrefix}-latin`, group, latinLabel, emptyDetail),
      pending(`${idPrefix}-letter`, group, letterLabel, emptyDetail),
      pending(`${idPrefix}-banned`, group, bannedLabel, emptyDetail),
    ];
  }
  const seen = scan(value);
  return [
    judged(
      `${idPrefix}-latin`,
      group,
      latinLabel,
      seen.unsupported.length === 0,
      "Letters are Latin, with digits, spaces, and ordinary punctuation.",
      `These characters are not Latin letters, digits, or ordinary punctuation: ${listed(seen.unsupported)}.`,
    ),
    judged(
      `${idPrefix}-letter`,
      group,
      letterLabel,
      seen.letters > 0,
      seen.letters === 1 ? "Contains 1 letter." : `Contains ${seen.letters} letters.`,
      "Add at least one letter. Digits alone are not enough.",
    ),
    judged(
      `${idPrefix}-banned`,
      group,
      bannedLabel,
      seen.banned.length === 0,
      "None of the characters Stripe disallows.",
      `Remove ${listed(seen.banned)}. Stripe reserves * for the prefix and suffix separator.`,
    ),
  ];
}

function descriptorRules(value: string): DescriptorRule[] {
  const label = "5 to 22 characters";
  if (value.length === 0) {
    return [
      pending(
        "descriptor-length",
        "descriptor",
        label,
        "Type the static descriptor to check its length.",
      ),
      ...characterRules(
        "descriptor",
        "descriptor",
        "",
        "Type the static descriptor to check its characters.",
      ),
      pending(
        "descriptor-common",
        "descriptor",
        "More than a generic term",
        "Stripe wants a business or product name, not only a word like Payment.",
      ),
    ];
  }
  const seen = scan(value);
  const lengthOk = seen.length >= STATEMENT_MIN && seen.length <= STATEMENT_MAX;
  return [
    judged(
      "descriptor-length",
      "descriptor",
      label,
      lengthOk,
      `${seen.length} characters.`,
      seen.length < STATEMENT_MIN
        ? `${seen.length} characters. Add more until it is at least ${STATEMENT_MIN}.`
        : `${seen.length} characters. Shorten it to ${STATEMENT_MAX} or fewer.`,
    ),
    ...characterRules("descriptor", "descriptor", value, ""),
    judged(
      "descriptor-common",
      "descriptor",
      "More than a generic term",
      !onlyCommonTerms(value),
      "Names something more specific than a generic word.",
      "This is only generic words such as Payment or Online. Use the business or product name customers know.",
    ),
  ];
}

function prefixRules(prefix: string, suffix: string): DescriptorRule[] {
  const active = prefix.length > 0 || suffix.length > 0;
  const lengthLabel = "2 to 10 characters";
  const roomLabel = "Room left for the suffix";
  if (!active) {
    return [
      pending(
        "prefix-length",
        "prefix",
        lengthLabel,
        "Optional. A card charge can use a prefix of 2 to 10 characters.",
      ),
      ...characterRules("prefix", "prefix", "", "Optional until you set a prefix or a suffix."),
      pending(
        "prefix-room",
        "prefix",
        roomLabel,
        "Stripe keeps 22 characters for the prefix, the asterisk, the space, and the suffix.",
      ),
    ];
  }
  if (prefix.length === 0) {
    return [
      judged(
        "prefix-length",
        "prefix",
        lengthLabel,
        false,
        "",
        "A dynamic suffix needs a shortened prefix of 2 to 10 characters.",
      ),
      ...characterRules("prefix", "prefix", "", "Set the prefix to check its characters."),
      judged(
        "prefix-room",
        "prefix",
        roomLabel,
        false,
        "",
        "Set a prefix before counting the characters left for the suffix.",
      ),
    ];
  }
  const seen = scan(prefix);
  const lengthOk = seen.length >= PREFIX_MIN && seen.length <= PREFIX_MAX;
  const room = suffixRoom(seen.length);
  return [
    judged(
      "prefix-length",
      "prefix",
      lengthLabel,
      lengthOk,
      `${seen.length} characters.`,
      seen.length < PREFIX_MIN
        ? `${seen.length} characters. A prefix needs at least ${PREFIX_MIN}.`
        : `${seen.length} characters. Shorten the prefix to ${PREFIX_MAX} or fewer.`,
    ),
    ...characterRules("prefix", "prefix", prefix, ""),
    judged(
      "prefix-room",
      "prefix",
      roomLabel,
      lengthOk && room >= 10,
      `${room} characters left after * and the space. A suffix of 10 or fewer always fits a valid prefix.`,
      lengthOk
        ? "This prefix does not leave the 10 characters Stripe keeps for a suffix."
        : "Fix the prefix length before counting suffix room.",
    ),
  ];
}

function suffixRules(prefix: string, suffix: string): DescriptorRule[] {
  const active = prefix.length > 0 || suffix.length > 0;
  const apiLabel = "Suffix is 22 characters or fewer";
  const completeLabel = "Full line is 22 characters or fewer";
  if (!active) {
    return [
      ...characterRules(
        "suffix",
        "suffix",
        "",
        "Optional. The suffix is the part that changes per charge.",
      ),
      pending(
        "suffix-length",
        "suffix",
        apiLabel,
        "Stripe rejects a suffix longer than 22 characters on its own.",
      ),
      pending(
        "complete-length",
        "suffix",
        completeLabel,
        "The line customers see is the prefix, an asterisk, a space, and the suffix.",
      ),
    ];
  }
  if (suffix.length === 0) {
    return [
      ...characterRules("suffix", "suffix", "", "Add a suffix to check its characters."),
      pending(
        "suffix-length",
        "suffix",
        apiLabel,
        "Add a suffix. Stripe checks it against a 22 character limit.",
      ),
      pending(
        "complete-length",
        "suffix",
        completeLabel,
        "Add a suffix to see whether the full line fits.",
      ),
    ];
  }
  const seen = scan(suffix);
  const apiOk = seen.length <= STATEMENT_MAX;
  const complete = `${prefix}${DESCRIPTOR_SEPARATOR}${suffix}`;
  const completeLength = scan(complete).length;
  const fits =
    prefix.length > 0 && completeLength <= STATEMENT_MAX && completeLength >= STATEMENT_MIN;
  let completeDetail: string;
  if (prefix.length === 0) {
    completeDetail = "Add a prefix. Stripe does not show a suffix on its own.";
  } else if (completeLength <= STATEMENT_MAX) {
    completeDetail = `${completeLength} characters: ${complete}.`;
  } else if (seen.length <= STATEMENT_MAX) {
    completeDetail = `${completeLength} characters. Stripe may accept the suffix and then cut the statement at ${STATEMENT_MAX}, so the customer can miss the end.`;
  } else {
    completeDetail = `The suffix itself is over ${STATEMENT_MAX} characters, so the request fails before a statement line is built.`;
  }
  return [
    ...characterRules("suffix", "suffix", suffix, ""),
    judged(
      "suffix-length",
      "suffix",
      apiLabel,
      apiOk,
      `${seen.length} characters, within the suffix limit.`,
      `${seen.length} characters. Stripe rejects a suffix over ${STATEMENT_MAX} characters.`,
    ),
    judged("complete-length", "suffix", completeLabel, fits, completeDetail, completeDetail),
  ];
}

function summaryFor(rules: DescriptorRule[]): string {
  const active = rules.filter((rule) => rule.status !== "pending");
  if (active.length === 0) return "Type a descriptor to check it. Nothing is sent to a server.";
  const failed = active.filter((rule) => rule.status === "fail").length;
  if (failed === 0) {
    return active.length === 1
      ? "Passes the 1 check that applies."
      : `Passes all ${active.length} checks that apply.`;
  }
  return failed === 1
    ? `1 of ${active.length} checks failed.`
    : `${failed} of ${active.length} checks failed.`;
}

function previewFor(input: DescriptorInput): { preview: string; previewNote: string } {
  const { descriptor, prefix, suffix } = input;
  if (prefix.length > 0 && suffix.length > 0) {
    const note =
      descriptor.length > 0 ? ` Static descriptor for other charges: ${descriptor}.` : "";
    return {
      preview: `${prefix}${DESCRIPTOR_SEPARATOR}${suffix}`,
      previewNote: `Card charge: prefix, asterisk, space, then suffix.${note}`,
    };
  }
  if (prefix.length > 0) {
    return {
      preview: `${prefix}${DESCRIPTOR_SEPARATOR}`,
      previewNote: "Card charge so far. The suffix is added after the asterisk and the space.",
    };
  }
  if (suffix.length > 0) {
    return {
      preview: suffix,
      previewNote: "A suffix is not a statement line on its own. Add the shortened prefix.",
    };
  }
  if (descriptor.length > 0) {
    return {
      preview: descriptor,
      previewNote: "Static statement descriptor, for charges that do not use a prefix and suffix.",
    };
  }
  return {
    preview: "YOUR BRAND",
    previewNote: "Type a descriptor to preview the statement line.",
  };
}

function tipsFor(input: DescriptorInput): string[] {
  const tips = [
    "Use the name the customer saw at checkout: your DBA or product name, not a processor or a parent company they have never heard of.",
    "Issuers often print the line in capitals and may shorten it. After a small live charge, compare the statement with the Charge's calculated_statement_descriptor in Stripe.",
    "If you sell more than one thing, put the product or the invoice in the suffix so two charges from you do not look the same.",
  ];
  const descriptor = input.descriptor;
  if (scan(descriptor).length > PREFIX_MAX && input.prefix.length === 0) {
    tips.push(
      "For card charges, Stripe can use this statement descriptor as the prefix and cut it to 10 characters. Set a shortened prefix you choose, so the cut is not a surprise.",
    );
  }
  if (looksLikeUrl(descriptor) && !onlyCommonTerms(descriptor)) {
    tips.push(
      "A URL on its own is allowed only when it clearly describes the charge. If customers would not recognize the domain, lead with the brand name.",
    );
  }
  const accented = [descriptor, input.prefix, input.suffix].some((value) => scan(value).accented);
  if (accented) {
    tips.push(
      "Some issuers only print basic Latin letters, digits, and a few marks. An accented letter may be changed or dropped on the statement.",
    );
  }
  return tips;
}

/** Trimmed fields. Leading and trailing spaces are not part of the descriptor a customer should see. */
export function checkDescriptor(raw: DescriptorInput): DescriptorReport {
  const input = {
    descriptor: raw.descriptor.trim(),
    prefix: raw.prefix.trim(),
    suffix: raw.suffix.trim(),
  };
  const rules = [
    ...descriptorRules(input.descriptor),
    ...prefixRules(input.prefix, input.suffix),
    ...suffixRules(input.prefix, input.suffix),
  ];
  const preview = previewFor(input);
  return { ...preview, summary: summaryFor(rules), rules, tips: tipsFor(input) };
}
