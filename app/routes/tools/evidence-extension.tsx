import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { ButtonLink, Link } from "capsomer/react/link";
import "capsomer/button.css";

import { ExtensionPicture } from "~/components/extension-picture";
import { Closing } from "~/components/home-parts";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { FeatureBlocks, ProductFAQ } from "~/components/product-sections-cap";
import { CHROME_EXTENSION_URL } from "~/lib/constants";
import { siteUrlLoader } from "~/lib/seo/site-url-loader";
import { PUBLIC_TOOLS, TOOLS_PATH } from "~/lib/tools/catalog";
import { toolPageMeta } from "~/lib/tools/page-meta";

import type { Route } from "./+types/evidence-extension";
import "~/products.css";
import "~/site-header.css";

const PATH = "/tools/dispute-evidence-extension";
const TOOL = PUBLIC_TOOLS.find((tool) => tool.path === PATH)!;

export function meta({ loaderData }: Route.MetaArgs) {
  return toolPageMeta(loaderData, {
    title: TOOL.title,
    description:
      "A free Chrome extension for Stripe disputes. Capture a web page as evidence, build one PDF for Stripe, and look up decline codes.",
    path: PATH,
  });
}

export const loader = siteUrlLoader;

const BLOCKS = [
  {
    title: "Capture a Page",
    body: "Open a page that supports your side, such as your refund policy or an email from the customer. Click the Foxhound icon to take a picture of it. Crop it, draw a box around the important line, and hide private details.",
    ui: (
      <ExtensionPicture
        name="capture"
        priority
        alt="A cancellation policy page in Chrome. Beside it, the extension shows the captured page cropped, with a box around one line and an email address hidden."
      />
    ),
  },
  {
    title: "Send It With Your Response",
    body: "Choose the dispute reason to see which files help. Download one PDF and upload it in Stripe. If the dispute is in Foxhound, add the files to it with one click.",
    ui: (
      <ExtensionPicture
        name="pdf"
        alt="A PDF page with the captured policy. Beside it, the extension lists the deadline, the files that help, and a button that downloads the PDF."
      />
    ),
  },
];

const FAQS = [
  {
    question: "Do I Need a Foxhound Account?",
    answer: "No. The captures, the PDF, and the decline codes work without one.",
  },
  {
    question: "Who Can See What I Capture?",
    answer: (
      <p>
        Your captures stay on your computer. Foxhound receives a file only when you add it to a
        dispute. The extension takes a picture only when you click its icon or press its shortcut.
        The <Link to="/privacy#evidence-extension">privacy policy</Link> has the details.
      </p>
    ),
  },
  {
    question: "What Else Does It Do?",
    answer:
      "It shows the days left to respond on its icon. It also looks up a Stripe decline code and gives you a reply to send to the customer.",
  },
  {
    question: "Which Browsers Does It Work In?",
    answer: "Chrome on a computer. It does not work on a phone.",
  },
];

const ADD_TO_CHROME = (
  <ButtonLink href={CHROME_EXTENSION_URL} away variant="primary" size="lg">
    Add to Chrome
  </ButtonLink>
);

export default function ChromeExtensionPage() {
  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        trail={[{ label: "Tools", href: TOOLS_PATH }, { label: TOOL.heading }]}
        title="Stripe Dispute Evidence Extension for Chrome"
        subtext="Capture the pages that support your side of a dispute. It is free, and it runs in Chrome on a computer."
        aside={ADD_TO_CHROME}
      />
      <FeatureBlocks blocks={BLOCKS} />
      <ProductFAQ name="extension-faq" faqs={FAQS} />
      <Closing
        title="Add Foxhound to Chrome"
        text="Foxhound is not made by Stripe or Google. Chrome is a trademark of Google LLC."
        actions={ADD_TO_CHROME}
      />
    </div>
  );
}

export const headers = () => publicPageHeaders();
