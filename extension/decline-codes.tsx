import { useRef, useState } from "react";
import { Button } from "capsomer/react/button";
import { CopyButton } from "capsomer/react/copy";
import { SearchField } from "capsomer/react/field";
import { CodeText } from "~/components/code-text";
import { CATEGORY_LABEL, declineCodePath, listDeclineCodeViews } from "~/lib/decline-codes/codes";
import { DECLINE_CONTENT } from "~/lib/decline-codes/content";
import type { DeclineCategory } from "~/lib/constants";
import { classifyDecline } from "~/lib/recovery/decline";
import {
  declineQueryMatches,
  declineSearchHaystack,
  declineSearchStatus,
  exactDeclineCode,
} from "~/lib/tools/decline-search";
import { dunningSequence } from "~/lib/tools/dunning-sequence";
import { MORE_CODES } from "./more-codes";

interface Code {
  code: string;
  displayName: string;
  category: DeclineCategory;
  meaning: string;
  howToFix: string;
  page: string;
}

/** Site codes left out: two are not in the list from Stripe, and more-codes.ts has its own no_action_taken. */
const NOT_LISTED = ["card_error", "no_action_taken", "service_unavailable"];

const CODES: Code[] = [
  ...listDeclineCodeViews()
    .filter((view) => !NOT_LISTED.includes(view.code))
    .map((view) => ({
      ...view,
      ...DECLINE_CONTENT[view.code]!,
      page: `https://foxhoundapp.com${declineCodePath(view.code)}`,
    })),
  ...MORE_CODES.map((more) => ({
    ...more,
    category: classifyDecline(more.code),
    page: "https://docs.stripe.com/declines/codes",
  })),
].sort((a, b) => a.displayName.localeCompare(b.displayName));

/** The first word of the answer to "Can a retry fix it?", so the list and the code agree. */
const retry = ({ howToFix }: Code) => /^(Yes|Sometimes|Rarely)/.exec(howToFix)?.[0] ?? "No";

/** Asks for a new card without guessing the cause. Null where a new card does not fix it and there is no other reply. */
function replyFor({ code, category }: Code): string | null {
  if (code === "duplicate_transaction") return null;
  if (code === "call_issuer")
    return "Hi [customer name],\n\nA payment to [company name] did not go through.\nThe amount is [amount].\n\nYour bank has asked you to call. The number is on the back of your card. Tell us when you have called, and we will try the payment again.\n\n[company name]";
  if (code.startsWith("authentication_"))
    return "Hi [customer name],\n\nA payment to [company name] did not go through.\nThe amount is [amount].\n\nYour bank wants you to confirm it. You can do that here: [payment link].\n\n[company name]";
  const known = code === "expired_card" || category === "revoked";
  const { emails } = dunningSequence({
    company: "",
    tone: "plain",
    category: known ? category : "unknown",
  });
  return emails[0]?.body ?? null;
}

function DeclineCode({ view }: { view: Code }) {
  const { meaning, howToFix } = view;
  const reply = replyFor(view);
  return (
    <section className="cap-stack" data-gap="3" aria-label={view.displayName}>
      <div>
        <h2 className="fx-title">{view.displayName}</h2>
        {meaning.includes(view.code) ? null : <code className="fx-quiet">{view.code}</code>}
      </div>
      <h3 className="fx-subhead">Can a retry fix it?</h3>
      <p className="fx-lines">
        <CodeText text={howToFix} />
      </p>
      <h3 className="fx-subhead">What it means</h3>
      <p>
        <CodeText text={meaning} />
      </p>
      {reply ? (
        <>
          <div className="fx-need">
            <h3 className="fx-subhead">Reply to the customer</h3>
            <CopyButton size="sm" variant="default" text={reply}>
              Copy reply
            </CopyButton>
          </div>
          {(view.category === "fraud" && view.code !== "transaction_not_allowed") ||
          view.code === "merchant_blacklist" ? (
            <p className="fx-quiet">Do not tell the customer the reason for this decline.</p>
          ) : null}
          {retry(view) === "Yes" && !howToFix.includes("before you email") ? (
            <p className="fx-quiet">Send this only after the retries fail.</p>
          ) : null}
          <pre className="fx-reply">{reply}</pre>
        </>
      ) : null}
      <p className="fx-quiet">
        <a href={view.page} target="_blank" rel="noreferrer">
          More about this code
        </a>
      </p>
    </section>
  );
}

export function DeclineCodes() {
  const [query, setQuery] = useState("");
  const top = useRef<HTMLDivElement>(null);
  const found = CODES.filter((view) =>
    declineQueryMatches(
      declineSearchHaystack({ ...view, category: CATEGORY_LABEL[view.category] }),
      query,
    ),
  );
  // A whole code opens even when it starts other names too.
  const exact = exactDeclineCode(
    query,
    CODES.map((v) => v.code),
  );
  const view = found.length === 1 ? found[0]! : (CODES.find((v) => v.code === exact) ?? null);

  /** The list and the code take each other's place, so the focus goes back to the top. */
  function show(code: string) {
    setQuery(code);
    top.current?.focus();
    window.scrollTo(0, 0);
  }

  return (
    <div
      ref={top}
      role="group"
      aria-label="Decline codes"
      tabIndex={-1}
      className="fx-codes cap-stack"
      data-gap="4"
    >
      <SearchField
        label="Decline code"
        value={query}
        placeholder="e.g. insufficient_funds"
        onChange={setQuery}
      />
      <p role="status" className={query && !view ? "fx-quiet" : "cap-sr-only"}>
        {view ? view.displayName : declineSearchStatus(query, found.length, CODES.length)}
      </p>
      {view ? (
        <>
          <div>
            <Button size="sm" onClick={() => show("")}>
              All codes
            </Button>
          </div>
          <DeclineCode view={view} />
        </>
      ) : (
        <>
          {found.length ? null : (
            <a
              href="https://docs.stripe.com/declines/codes"
              target="_blank"
              rel="noreferrer"
              className="fx-link"
            >
              See the full list from Stripe
            </a>
          )}
          <table className="fx-index">
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Can a retry fix it?</th>
              </tr>
            </thead>
            <tbody>
              {(found.length ? found : CODES).map((v) => (
                <tr key={v.code} data-retry={retry(v)}>
                  <td>
                    <button type="button" onClick={() => show(v.code)}>
                      {v.displayName}
                    </button>
                  </td>
                  <td>{retry(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
