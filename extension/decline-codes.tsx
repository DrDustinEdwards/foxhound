import { useState } from "react";
import { CopyButton } from "capsomer/react/copy";
import { Disclosure } from "capsomer/react/disclosure";
import { SearchField } from "capsomer/react/field";
import { CodeText } from "~/components/code-text";
import { CATEGORY_LABEL, declineCodePath, listDeclineCodeViews } from "~/lib/decline-codes/codes";
import type { DeclineCodeView } from "~/lib/decline-codes/codes";
import { DECLINE_CONTENT } from "~/lib/decline-codes/content";
import {
  declineQueryMatches,
  declineSearchHaystack,
  declineSearchStatus,
} from "~/lib/tools/decline-search";
import { dunningSequence } from "~/lib/tools/dunning-sequence";

const CODES = listDeclineCodeViews();

/** An email that asks for a new card, without a guess at the cause. A code that a new card does not fix has its own, or none. */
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

function DeclineCode({ view, alone }: { view: DeclineCodeView; alone: boolean }) {
  const { meaning, howToFix } = DECLINE_CONTENT[view.code]!;
  const reply = replyFor(view);
  return (
    <Disclosure summary={view.displayName} defaultOpen={alone}>
      <div className="cap-stack" data-gap="3">
        <code className="fx-quiet">{view.code}</code>
        <p>
          <CodeText text={meaning} />
        </p>
        <h2 className="fx-subhead">Can a retry fix it?</h2>
        <p className="fx-lines">
          <CodeText text={howToFix} />
        </p>
        {reply ? (
          <>
            <h2 className="fx-subhead">Reply to the customer</h2>
            {view.category === "fraud" && view.code !== "transaction_not_allowed" ? (
              <p className="fx-quiet">Do not tell the customer the reason for this decline.</p>
            ) : null}
            {view.retryable ? (
              <p className="fx-quiet">Send this only after the retries fail.</p>
            ) : null}
            <pre className="fx-reply">{reply}</pre>
            <div>
              <CopyButton size="sm" variant="default" text={reply}>
                Copy reply
              </CopyButton>
            </div>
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
      </div>
    </Disclosure>
  );
}

/** What each Stripe decline code means, what to do, and what to tell the customer. */
export function DeclineCodes() {
  const [query, setQuery] = useState("");
  const found = CODES.filter((view) =>
    declineQueryMatches(
      declineSearchHaystack({ ...view, category: CATEGORY_LABEL[view.category] }),
      query,
    ),
  );
  const alone = found.length === 1;
  return (
    <>
      <SearchField
        label="Decline code"
        help="Type the code or the words Stripe shows."
        value={query}
        onChange={setQuery}
      />
      <p role="status" className="fx-quiet">
        {declineSearchStatus(query, found.length, CODES.length)}
      </p>
      <div>
        {found.map((view) => (
          <DeclineCode key={`${view.code} ${alone}`} view={view} alone={alone} />
        ))}
      </div>
    </>
  );
}
