import { useRef, useState } from "react";
import { Button } from "capsomer/react/button";
import { CopyButton } from "capsomer/react/copy";
import { SearchField } from "capsomer/react/field";
import { CodeText } from "~/components/code-text";
import { CATEGORY_LABEL, declineCodePath, listDeclineCodeViews } from "~/lib/decline-codes/codes";
import type { DeclineCodeView } from "~/lib/decline-codes/codes";
import { DECLINE_CONTENT } from "~/lib/decline-codes/content";
import {
  declineQueryMatches,
  declineSearchHaystack,
  declineSearchStatus,
  exactDeclineCode,
} from "~/lib/tools/decline-search";
import { dunningSequence } from "~/lib/tools/dunning-sequence";

const CODES = listDeclineCodeViews().sort((a, b) => a.displayName.localeCompare(b.displayName));

/** By the first word of each code's own answer to "Can a retry fix it?". */
const ANSWERS: [heading: string, answer: RegExp][] = [
  ["A retry can work", /^Yes/],
  ["It depends", /^(Sometimes|Rarely)/],
  ["Do not retry", /^(No|Generally no)\b/],
];

/** Asks for a new card without guessing the cause. Null where a new card does not fix it and there is no other reply. */
function replyFor({ code, category }: DeclineCodeView): string | null {
  if (code === "duplicate_transaction") return null;
  if (code === "call_issuer")
    return "Hi [customer name],\n\nA payment to [company name] did not go through.\nThe amount is [amount].\n\nYour bank has asked you to call. The number is on the back of your card. Tell us when you have called, and we will try the payment again.\n\n[company name]";
  const known = code === "expired_card" || category === "revoked";
  const { emails } = dunningSequence({
    company: "",
    tone: "plain",
    category: known ? category : "unknown",
  });
  return emails[0]?.body ?? null;
}

function DeclineCode({ view }: { view: DeclineCodeView }) {
  const { meaning, howToFix } = DECLINE_CONTENT[view.code]!;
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
          {view.category === "fraud" && view.code !== "transaction_not_allowed" ? (
            <p className="fx-quiet">Do not tell the customer the reason for this decline.</p>
          ) : null}
          {view.retryable && !howToFix.includes("before you email") ? (
            <p className="fx-quiet">Send this only after the retries fail.</p>
          ) : null}
          <pre className="fx-reply">{reply}</pre>
        </>
      ) : null}
      <p className="fx-quiet">
        <a
          href={`https://foxhoundapp.com${declineCodePath(view.code)}`}
          target="_blank"
          rel="noreferrer"
        >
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
  const exact = exactDeclineCode(query, Object.keys(DECLINE_CONTENT));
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
        ANSWERS.map(([heading, answer]) => {
          const group = (found.length ? found : CODES).filter((v) =>
            answer.test(DECLINE_CONTENT[v.code]!.howToFix),
          );
          return group.length ? (
            <section key={heading}>
              <h2 className="fx-subhead">{heading}</h2>
              <ul className="fx-index">
                {group.map((v) => (
                  <li key={v.code}>
                    <button type="button" onClick={() => show(v.code)}>
                      {v.displayName}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null;
        })
      )}
    </div>
  );
}
