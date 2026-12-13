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

// Letters, digits, space, and the punctuation Stripe's Latin descriptor leaves after the
// disallowed set is removed. A character outside this set fails the Latin check.
const ALLOWED = /[A-Za-z0-9 .,&#/:()+-]/;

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
}

export interface DescriptorResult {
  /** The line a card statement would show, cut at 22 characters when Stripe would truncate. */
  preview: string;
  previewNote: string;
  checks: DescriptorCheck[];
  tips: string[];
  ok: boolean;
}

function trim(value: string): string {
  return value.trim();
}

function hasLetter(value: string): boolean {
  return /[A-Za-z]/.test(value);
}

function disallowedIn(value: string): string[] {
  const found = new Set<string>();
  for (const ch of value) if ((DISALLOWED as readonly string[]).includes(ch)) found.add(ch);
  return [...found];
}

function latinOk(value: string): boolean {
  for (const ch of value) {
    if ((DISALLOWED as readonly string[]).includes(ch)) continue;
    if (!ALLOWED.test(ch)) return false;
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
  };
}

function latinCheck(value: string, id: string, name: string): DescriptorCheck {
  const pass = latinOk(value);
  return {
    id,
    label: "Latin characters",
    pass,
    detail: pass
      ? `The ${name} uses Latin letters, digits, and simple punctuation.`
      : `The ${name} contains a character outside Latin letters, digits, spaces, and . , - & # / : + ( ).`,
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

export function checkStatementDescriptor(input: DescriptorInput): DescriptorResult {
  const descriptor = trim(input.descriptor);
  const prefix = trim(input.prefix);
  const suffix = trim(input.suffix);
  const checks: DescriptorCheck[] = [];

  if (descriptor)
    checks.push(...fieldChecks(descriptor, "descriptor", DESCRIPTOR_MIN, DESCRIPTOR_MAX));
  else {
    checks.push({
      id: "descriptor-length",
      label: `${DESCRIPTOR_MIN} to ${DESCRIPTOR_MAX} characters`,
      pass: false,
      detail: "Enter the statement descriptor. Stripe requires 5 to 22 characters.",
    });
  }

  const cardPrefixPass = prefix
    ? prefix.length >= PREFIX_MIN && prefix.length <= PREFIX_MAX
    : descriptor.length >= PREFIX_MIN && descriptor.length <= PREFIX_MAX;
  checks.push({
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
  });

  if (prefix) checks.push(...fieldChecks(prefix, "prefix", PREFIX_MIN, PREFIX_MAX));
  if (suffix) {
    checks.push(
      ...fieldChecks(suffix, "suffix", 1, DESCRIPTOR_MAX).filter((c) => c.id !== "suffix-length"),
    );
    checks.push({
      id: "suffix-length",
      label: "Suffix is at most 22 characters",
      pass: suffix.length <= DESCRIPTOR_MAX,
      detail:
        suffix.length <= DESCRIPTOR_MAX
          ? `${suffix.length} characters. Stripe checks the suffix on its own against 22.`
          : `${suffix.length} characters. A suffix longer than 22 is rejected, even before it is joined to the prefix.`,
    });
    const head = prefix || descriptor.slice(0, PREFIX_MAX);
    const complete = `${head}${PREFIX_SEPARATOR}${suffix}`;
    const room = Math.max(0, DESCRIPTOR_MAX - head.length - PREFIX_SEPARATOR.length);
    const fits = complete.length <= DESCRIPTOR_MAX;
    checks.push({
      id: "complete-length",
      label: "Suffix fits after the prefix",
      pass: fits && head.length > 0,
      detail: !head
        ? "There is no prefix to join the suffix to."
        : fits
          ? `${complete.length} characters in ${head}${PREFIX_SEPARATOR}${suffix}. ${room} characters were free for the suffix.`
          : `${complete.length} characters. This prefix leaves ${room} for the suffix, so Stripe would keep the request and cut the combined line to 22. A suffix of 10 characters or fewer fits any valid prefix.`,
    });
  }

  const shown = previewOf(descriptor, prefix, suffix);
  const tips = recognizabilityTips(descriptor, prefix, suffix, shown.preview);
  return { ...shown, checks, tips, ok: checks.every((c) => c.pass) };
}

function previewOf(
  descriptor: string,
  prefix: string,
  suffix: string,
): Pick<DescriptorResult, "preview" | "previewNote"> {
  if (!descriptor && !prefix && !suffix) {
    return {
      preview: "Your descriptor",
      previewNote:
        "A sample card line. The amount on a real statement is the charge, not this preview.",
    };
  }
  if (suffix) {
    const head = prefix || descriptor.slice(0, PREFIX_MAX);
    const complete = head ? `${head}${PREFIX_SEPARATOR}${suffix}` : suffix;
    const cut = complete.length > DESCRIPTOR_MAX;
    return {
      preview: cut ? complete.slice(0, DESCRIPTOR_MAX) : complete,
      previewNote: cut
        ? "Sample card line, cut at 22 characters the way Stripe truncates a combined descriptor. The issuer still chooses what to print."
        : prefix
          ? "Sample card line: the shortened prefix, an asterisk, a space, and the suffix."
          : "Sample card line. No shortened prefix is set, so the first 10 characters of the statement descriptor stand in as the prefix.",
    };
  }
  if (prefix) {
    return {
      preview: prefix,
      previewNote: descriptor
        ? "Sample card prefix. Other charges still use the statement descriptor, not this shortened prefix."
        : "Sample card prefix. The account still needs a statement descriptor for charges that are not card payments.",
    };
  }
  return {
    preview: descriptor,
    previewNote:
      descriptor.length > PREFIX_MAX
        ? "Sample statement line. Without a shortened prefix, card charges keep only the first 10 characters."
        : "Sample statement line, with no suffix. Issuers often print this in capitals.",
  };
}

function recognizabilityTips(
  descriptor: string,
  prefix: string,
  suffix: string,
  preview: string,
): string[] {
  const tips = [
    "Use the name customers already know from your site or signup. Stripe asks for your doing-business-as name, not a parent company or a payment processor.",
    "Issuers often print the line in capitals. A descriptor that only makes sense with mixed case will not read that way on a statement.",
  ];
  const shown = (suffix ? preview : prefix || descriptor).toLowerCase();
  const words = shown.split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length === 1 && words[0] && COMMON_TERMS.has(words[0])) {
    tips.push(
      `"${words[0]}" is a common word on its own. Stripe says a descriptor must be more than one common term. Put the brand customers know beside it.`,
    );
  }
  if (
    /^(https?:\/\/)?(www\.)?[a-z0-9-]+\.[a-z]{2,}(\/.*)?$/i.test((prefix || descriptor).trim()) &&
    !suffix
  ) {
    tips.push(
      "A website on its own is allowed only when it clearly describes the charge. A brand name next to it is easier to recognize.",
    );
  }
  if (!prefix && descriptor.length > PREFIX_MAX) {
    tips.push(
      "Set a shortened prefix of 2 to 10 characters that is still the brand, and put the product in the suffix.",
    );
  } else if (prefix && !suffix) {
    const room = DESCRIPTOR_MAX - prefix.length - PREFIX_SEPARATOR.length;
    tips.push(
      `This prefix leaves ${room} characters for a dynamic suffix. A suffix of 10 characters or fewer fits any valid prefix, because Stripe reserves at least that many.`,
    );
  }
  if (prefix && suffix) {
    tips.push(
      "Put the brand in the prefix and the product or the invoice in the suffix, so a customer with more than one product can tell the charges apart.",
    );
  }
  return tips;
}
