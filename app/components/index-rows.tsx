import type { ReactNode } from "react";

import { Link } from "capsomer/react/link";

import "~/board.css";
import { HUB_COPY } from "~/lib/marketing/products-hub";
import type { ProductKey } from "~/lib/marketing/products";

// A ruled list of the pages a hub leads to: the name as the row's link, what it is, and one closing cell (a price, a button). The public hubs' one list, in place of card grids.

export interface IndexRow {
  to: string;
  title: string;
  text: ReactNode;
  end?: ReactNode;
  rel?: string;
}

export function IndexRows({ rows }: { rows: IndexRow[] }) {
  return (
    <ul role="list" className="fh-mk-rows">
      {rows.map((row) => (
        <li key={row.to} className="fh-index-row">
          <Link to={row.to} rel={row.rel} className="fh-item-title fh-semibold">
            {row.title}
          </Link>
          <span className="fh-small fh-relaxed fh-soft">{row.text}</span>
          {row.end ? <span className="fh-small">{row.end}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** A product's price on its row: filled for a fee, outlined for free. */
export function PricePlate({ product }: { product: ProductKey }) {
  const { price, free } = HUB_COPY[product];
  return (
    <span className="fh-plate" data-free={free ? "" : undefined}>
      {price}
    </span>
  );
}
