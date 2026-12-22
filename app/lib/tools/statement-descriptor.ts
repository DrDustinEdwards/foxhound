// Stripe statement descriptor rules, checked in the browser. The source is Stripe's statement
// descriptor guide (https://docs.stripe.com/get-started/account/statement-descriptors): length,
// Latin characters, a letter, the disallowed set, the shortened prefix, and room for a suffix.
// Nothing here calls Stripe. A pass means the text meets those published rules, not that an
// issuer will print it unchanged.

const DESCRIPTOR_MIN = 5;
const DESCRIPTOR_MAX = 22;
const PREFIX_MIN = 2;
const PREFIX_MAX = 10;
/** The asterisk and the space Stripe inserts between a prefix and a suffix. */
const PREFIX_SEPARATOR = "* ";

const DISALLOWED = ["<", ">", "\\", "'", '"', "*"] as const;

const COMMON_TERMS = new Set([
  "payment",
  "payments",
  "online",
  "charge",
  "invoice",
  "billing",
  "bill",
  "service",
  "subscription",
  "card",
  "order",
  "purchase",
  "merchant",
  "stripe",
]);

export interface DescriptorInput {
  descriptor: string;
  prefix: string;
  suffix: string;
}

export interface DescriptorCheck {
  id: string;
  label: string;
  pass: boolean;
  detail: string;
  /** A warning is shown, and it does not fail the length and character result. */
  kind: "rule" | "warning";
}

export interface DescriptorResult {
  /** The line a card statement would show, cut at 22 characters when Stripe would truncate. */
  preview: string;
  previewNote: string;
  checks: DescriptorCheck[];
  tips: string[];
  ok: boolean;
}

function hasLetter(value: string): boolean {
  return /[A-Za-z]/.test(value);
}

function disallowedIn(value: string): string[] {
  const found = new Set<string>();
  for (const ch of value) if ((DISALLOWED as readonly string[]).includes(ch)) found.add(ch);
  return [...found];
}

/** Latin script, or a non-letter in the Latin-1 block (digits, space, ? and _). The six banned characters are a separate check. */
function isLatinCharacter(ch: string): boolean {
  if (/\p{Script=Latin}/u.test(ch)) return true;
  const cp = ch.codePointAt(0) ?? 0;
  return cp <= 0xff && !/\p{L}/u.test(ch);
}

function latinOk(value: string): boolean {
  for (const ch of value) {
    if ((DISALLOWED as readonly string[]).includes(ch)) continue;
    if (!isLatinCharacter(ch)) return false;
  }
  return true;
}

function lengthDetail(value: string, min: number, max: number, name: string): DescriptorCheck {
  const n = value.length;
  const pass = n >= min && n <= max;
  return {
    id: `${name}-length`,
    label: `${min} to ${max} characters`,
    pass,
    detail: pass
      ? `${n} characters.`
      : n < min
        ? `${n} characters. ${name === "prefix" ? "A shortened prefix" : "A statement descriptor"} needs at least ${min}.`
        : `${n} characters. Stripe keeps at most ${max}.`,
    kind: "rule",
  };
}

function letterCheck(value: string, id: string, name: string): DescriptorCheck {
  const pass = hasLetter(value);
  return {
    id,
    label: "At least one letter",
    pass,
    detail: pass
      ? `The ${name} contains a letter.`
      : `The ${name} needs a letter. Digits alone are not enough.`,
    kind: "rule",
  };
}

function latinCheck(value: string, id: string, name: string): DescriptorCheck {
  const pass = latinOk(value);
  return {
    id,
    label: "Latin characters",
    pass,
    detail: pass
      ? `The ${name} uses Latin letters, including accented letters, or Latin-1 digits, spaces, and punctuation.`
      : `The ${name} contains a character outside the Latin script. Kanji and kana are not checked here.`,
    kind: "rule",
  };
}

function charCheck(value: string, id: string, name: string): DescriptorCheck {
  const found = disallowedIn(value);
  const pass = found.length === 0;
  return {
    id,
    label: "No disallowed characters",
    pass,
    detail: pass
      ? `The ${name} has none of < > \\ ' " *.`
      : `Remove ${found.join(" ")} from the ${name}. Stripe rejects < > \\ ' " *.`,
    kind: "rule",
  };
}

function fieldChecks(
  value: string,
  name: "descriptor" | "prefix" | "suffix",
  min: number,
  max: number,
): DescriptorCheck[] {
  const label =
    name === "prefix" ? "shortened prefix" : name === "suffix" ? "suffix" : "statement descriptor";
  return [
    {
      ...lengthDetail(value, min, max, name),
      label:
        name === "suffix" ? `Suffix is at most ${max} characters` : `${min} to ${max} characters`,
    },
    letterCheck(value, `${name}-letter`, label),
    latinCheck(value, `${name}-latin`, label),
    charCheck(value, `${name}-chars`, label),
  ];
}

export function descriptorInputFromForm(data: FormData): DescriptorInput {
  return {
    descriptor: String(data.get("descriptor") ?? ""),
    prefix: String(data.get("prefix") ?? ""),
    suffix: String(data.get("suffix") ?? ""),
  };
}

function rule(check: Omit<DescriptorCheck, "kind">): DescriptorCheck {
  return { ...check, kind: "rule" };
}

function warn(check: Omit<DescriptorCheck, "kind">): DescriptorCheck {
  return { ...check, kind: "warning" };
}

function hasEdgeSpace(value: string): boolean {
  return value.length > 0 && value !== value.trim();
}

function singleCommonTerm(line: string): string | null {
  const words = line
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 1 && words[0] && COMMON_TERMS.has(words[0])) return words[0];
  return null;
}

/** The sample line, never longer than 22 characters. */
function cutPreview(line: string): string {
  return line.length <= DESCRIPTOR_MAX ? line : line.slice(0, DESCRIPTOR_MAX);
}

export function descriptorSummary(result: Pick<DescriptorResult, "checks">): string {
  const rules = result.checks.filter((check) => check.kind === "rule" && !check.pass);
  const term = rules.filter((check) => check.id === "common-term");
  const other = rules.filter((check) => check.id !== "common-term");
  const dba = "This page cannot check that the line is your doing-business-as name.";
  if (rules.length === 0) return `Passes the length and character checks. ${dba}`;
  const parts: string[] = [];
  if (other.length === 1) parts.push("Fails 1 length or character check.");
  else if (other.length > 1) parts.push(`Fails ${other.length} length or character checks.`);
  if (term.length > 0) parts.push("Fails the single common term rule.");
  if (other.length === 0) parts.push("The length and character checks passed.");
  parts.push(dba);
  return parts.join(" ");
}

export function checkMark(check: DescriptorCheck): "Pass" | "Fail" | "Warning" {
  if (check.kind === "warning") return "Warning";
  return check.pass ? "Pass" : "Fail";
}

/** The mark's text classes, shared by the React checker and its island. */
export function checkMarkClass(check: DescriptorCheck): string {
  const mark = checkMark(check);
  return `${mark === "Pass" ? "fh-success" : mark === "Warning" ? "fh-brand" : "fh-error"} fh-small fh-medium`;
}

export function checkStatementDescriptor(input: DescriptorInput): DescriptorResult {
  const descriptor = input.descriptor;
  const prefix = input.prefix;
  const suffix = input.suffix;
  const checks: DescriptorCheck[] = [];

  if (descriptor)
    checks.push(...fieldChecks(descriptor, "descriptor", DESCRIPTOR_MIN, DESCRIPTOR_MAX));
  else {
    checks.push(
      rule({
        id: "descriptor-length",
        label: `${DESCRIPTOR_MIN} to ${DESCRIPTOR_MAX} characters`,
        pass: false,
        detail: "Enter the statement descriptor. Stripe requires 5 to 22 characters.",
      }),
    );
  }

  const cardPrefixPass = prefix
    ? prefix.length >= PREFIX_MIN && prefix.length <= PREFIX_MAX
    : descriptor.length >= PREFIX_MIN && descriptor.length <= PREFIX_MAX;
  checks.push(
    rule({
      id: "card-prefix",
      label: "Room for a card prefix",
      pass: cardPrefixPass,
      detail: prefix
        ? cardPrefixPass
          ? "A shortened prefix is set, so card charges do not have to cut the statement descriptor to 10 characters."
          : `The shortened prefix is ${prefix.length} characters. It needs 2 to 10.`
        : descriptor.length > PREFIX_MAX
          ? "No shortened prefix is set. Stripe uses the statement descriptor as the card prefix and keeps the first 10 characters."
          : descriptor.length >= PREFIX_MIN
            ? "The statement descriptor is within 10 characters, so it can stand as the card prefix."
            : "Set a shortened prefix of 2 to 10 characters, or a statement descriptor long enough to use as one.",
    }),
  );

  if (prefix && prefix.length < DESCRIPTOR_MIN && !suffix) {
    checks.push(
      warn({
        id: "short-prefix",
        label: "Prefix with no suffix",
        pass: false,
        detail: `A prefix of 2 to 10 is allowed. With no suffix, this ${prefix.length}-character prefix can be the whole card line, and a complete descriptor is 5 to 22 characters.`,
      }),
    );
  }

  if (prefix) checks.push(...fieldChecks(prefix, "prefix", PREFIX_MIN, PREFIX_MAX));
  if (suffix) {
    checks.push(
      ...fieldChecks(suffix, "suffix", 1, DESCRIPTOR_MAX).filter((c) => c.id !== "suffix-length"),
    );
    checks.push(
      rule({
        id: "suffix-length",
        label: "Suffix is at most 22 characters",
        pass: suffix.length <= DESCRIPTOR_MAX,
        detail:
          suffix.length <= DESCRIPTOR_MAX
            ? `${suffix.length} characters. Stripe checks the suffix on its own against 22.`
            : `${suffix.length} characters. A suffix longer than 22 is rejected, even before it is joined to the prefix.`,
      }),
    );
    const head = prefix || descriptor.slice(0, PREFIX_MAX);
    const complete = head ? `${head}${PREFIX_SEPARATOR}${suffix}` : suffix;
    if (!head) {
      checks.push(
        rule({
          id: "complete-length",
          label: "Suffix fits after the prefix",
          pass: false,
          detail: "There is no prefix to join the suffix to.",
        }),
      );
    } else if (suffix.length <= 10) {
      checks.push(
        rule({
          id: "complete-length",
          label: "Suffix fits after the prefix",
          pass: true,
          detail:
            "A suffix of 10 characters or fewer fits any valid prefix. Stripe sometimes leaves less than 22 minus the prefix minus 2, and still keeps at least 10.",
        }),
      );
    } else if (complete.length <= DESCRIPTOR_MAX) {
      checks.push(
        warn({
          id: "complete-length",
          label: "Suffix longer than the guaranteed 10",
          pass: false,
          detail: `${complete.length} characters on the formula of prefix, asterisk, space, and suffix. Stripe sometimes allows less room than that formula. A suffix of 10 or fewer is the length that always fits.`,
        }),
      );
    } else {
      checks.push(
        warn({
          id: "complete-length",
          label: "Combined line over 22 characters",
          pass: false,
          detail: `${complete.length} characters. Stripe accepts a suffix of 22 or fewer and may cut the combined line. The sample shows the first 22. A suffix of 10 or fewer always fits.`,
        }),
      );
    }
  }

  if ([descriptor, prefix, suffix].some(hasEdgeSpace)) {
    checks.push(
      warn({
        id: "edge-spaces",
        label: "Spaces at the ends",
        pass: false,
        detail:
          "Spaces at the start or end are included in the character count above. Statements often drop them.",
      }),
    );
  }

  const shown = previewOf(descriptor, prefix, suffix);
  const term = singleCommonTerm(shown.full);
  checks.push(
    rule({
      id: "common-term",
      label: "More than one common term",
      pass: term === null,
      detail: term
        ? `"${term}" is a single common term. Stripe requires more than that. Put the name customers know beside it.`
        : "The line is not a single common word such as payment or online.",
    }),
  );

  const tips = recognizabilityTips(descriptor, prefix, suffix);
  const ok = checks.filter((check) => check.kind === "rule").every((check) => check.pass);
  return { preview: shown.preview, previewNote: shown.previewNote, checks, tips, ok };
}

function previewOf(
  descriptor: string,
  prefix: string,
  suffix: string,
): { full: string; preview: string; previewNote: string } {
  if (!descriptor && !prefix && !suffix) {
    return {
      full: "",
      preview: "Your descriptor",
      previewNote:
        "A sample card line, at most 22 characters. The amount on a real statement is the charge, not this preview. Kanji and kana descriptors are not shown here.",
    };
  }
  let full: string;
  let note: string;
  if (suffix) {
    const head = prefix || descriptor.slice(0, PREFIX_MAX);
    full = head ? `${head}${PREFIX_SEPARATOR}${suffix}` : suffix;
    note = prefix
      ? "Sample card line: the shortened prefix, an asterisk, a space, and the suffix."
      : "Sample card line. No shortened prefix is set, so the first 10 characters of the statement descriptor stand in as the prefix.";
  } else if (prefix) {
    full = prefix;
    note = descriptor
      ? "Sample card prefix. Other charges still use the statement descriptor, not this shortened prefix."
      : "Sample card prefix. The account still needs a statement descriptor for charges that are not card payments.";
  } else {
    full = descriptor;
    note =
      descriptor.length > PREFIX_MAX
        ? "Sample statement line. Without a shortened prefix, card charges keep only the first 10 characters."
        : "Sample statement line, with no suffix. Issuers often print this in capitals.";
  }
  const cut = full.length > DESCRIPTOR_MAX;
  return {
    full,
    preview: cutPreview(full),
    previewNote: cut ? `${note} The sample is cut at 22 characters.` : note,
  };
}

function recognizabilityTips(descriptor: string, prefix: string, suffix: string): string[] {
  const tips = [
    "Use the name customers already know from your site or signup. Stripe asks for your doing-business-as name, not a parent company or a payment processor. This page cannot check that name.",
    "Issuers often print the line in capitals. A descriptor that only makes sense with mixed case will not read that way on a statement.",
    "Japanese kanji and kana descriptors use different length rules. This checker covers the Latin descriptor only.",
  ];
  if (
    /^(https?:\/\/)?(www\.)?[a-z0-9-]+\.[a-z]{2,}(\/.*)?$/i.test((prefix || descriptor).trim()) &&
    !suffix
  ) {
    tips.push(
      "A website on its own is allowed only when it clearly describes the charge. A brand name next to it is easier to recognize.",
    );
  }
  if (prefix && suffix) {
    tips.push(
      "Put the brand in the prefix and the product or the invoice in the suffix, so a customer with more than one product can tell the charges apart.",
    );
  }
  return tips;
}
