import type { CaptureDispute, CaptureFile } from "~/lib/disputes/capture-link";
import type { EvidenceFileKind } from "~/lib/disputes/evidence-files";

// Everything the extension keeps, in IndexedDB on this computer. The service worker writes a capture before the panel is open, so both read it from here.

export interface Case extends CaptureDispute {
  /** The dispute page in Foxhound, or null for a dispute answered in Stripe. */
  url: string | null;
  held: EvidenceFileKind[];
  /** Files waiting for the dispute page to take them. */
  outbox: CaptureFile[];
  refused: { kind: EvidenceFileKind; message: string }[];
  /** The cover letter, the first page of a PDF for Stripe. */
  letter?: string;
  /** The merchant has responded, so the toolbar icon stops counting. */
  done?: boolean;
}

/** A rectangle on the picture, in fractions of its width and height. */
export interface Mark {
  id: number;
  tool: "crop" | "box" | "cover";
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Draft {
  marks: Mark[];
  kind: string;
  note: string;
  everyDispute: boolean;
}

export interface Capture {
  id: string;
  /** Null for a page kept for every dispute. */
  caseId: string | null;
  /** Null until the merchant saves it: a new picture. */
  kind: EvidenceFileKind | null;
  url: string;
  title: string;
  takenAt: number;
  note: string;
  image: Blob;
  /** Picture pixels to one page pixel. */
  scale: number;
  /** The unsaved edits, handed over when the merchant opens the larger editor. */
  draft?: Draft;
}

interface State {
  id: "state";
  activeCase: string | null;
  notice: string | null;
}

export interface Tables {
  cases: Case;
  captures: Capture;
  state: State;
}

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function table<N extends keyof Tables>(name: N, mode: IDBTransactionMode) {
  const open = indexedDB.open("foxhound-evidence", 1);
  open.onupgradeneeded = () => {
    for (const store of ["cases", "captures", "state"])
      open.result.createObjectStore(store, { keyPath: "id" });
  };
  const db = await settle(open);
  const transaction = db.transaction(name, mode);
  transaction.oncomplete = () => db.close();
  return transaction.objectStore(name);
}

const changes = new BroadcastChannel("changes");

export function onChange(name: keyof Tables, listener: () => void): () => void {
  const heard = new BroadcastChannel("changes");
  heard.onmessage = ({ data }) => {
    if (data === name) listener();
  };
  return () => heard.close();
}

export async function list<N extends keyof Tables>(name: N): Promise<Tables[N][]> {
  return settle((await table(name, "readonly")).getAll());
}

export async function read<N extends keyof Tables>(
  name: N,
  id: string,
): Promise<Tables[N] | undefined> {
  return settle((await table(name, "readonly")).get(id));
}

/** Resolves once the transaction's writes are saved, not only asked for. */
function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", () => reject(transaction.error));
    transaction.addEventListener("abort", () => reject(transaction.error));
  });
}

/** Changes a row in one transaction, so the panel and the service worker cannot lose each other's write. `change` returns the new row, or undefined to leave it. */
export async function update<N extends keyof Tables>(
  name: N,
  id: string,
  change: (row: Tables[N] | undefined) => Tables[N] | undefined,
): Promise<void> {
  const store = await table(name, "readwrite");
  const found = store.get(id);
  found.onsuccess = () => {
    const row = change(found.result);
    if (row) store.put(row);
  };
  await committed(store.transaction);
  changes.postMessage(name);
}

export async function remove(name: keyof Tables, id: string): Promise<void> {
  const store = await table(name, "readwrite");
  store.delete(id);
  await committed(store.transaction);
  changes.postMessage(name);
}

export function setState(change: Partial<Omit<State, "id">>): Promise<void> {
  return update("state", "state", (row) => ({
    id: "state",
    activeCase: null,
    notice: null,
    ...row,
    ...change,
  }));
}
