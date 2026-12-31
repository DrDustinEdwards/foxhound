/// <reference types="chrome" />
import { CAPTURE_PORT, type PageMessage } from "~/lib/disputes/capture-link";
import { showDaysLeft } from "./days-left";
import { list, onChange, read, remove, setState, update } from "./store";

const NO_PICTURE = "Your browser does not allow a picture of this page.";
const NOT_DRAWN = "This page is still loading. Once you can see it, click the Foxhound icon again.";

/** Beside the page: Chrome's side panel, or Firefox's sidebar, which only the toolbar icon's click may open. */
async function openPanel(where: { windowId: number } | { tabId: number }) {
  if (chrome.sidePanel) await chrome.sidePanel.open(where);
  else
    await (
      chrome as unknown as { sidebarAction: { open: () => Promise<void> } }
    ).sidebarAction.open();
}

/** The open dispute pages, by dispute. A page opens a new port whenever Chrome stops this worker. */
const pages = new Map<string, chrome.runtime.Port>();

/** A picture the merchant never saved is kept this long. */
const UNSAVED_MS = 30 * 24 * 60 * 60 * 1000;

async function dropOldPictures() {
  const old = Date.now() - UNSAVED_MS;
  for (const picture of await list("captures"))
    if (picture.kind === null && picture.takenAt < old) await remove("captures", picture.id);
}
void dropOldPictures();

// Chrome drops the days on the icon when it closes, and they change overnight.
void showDaysLeft();
void chrome.action.setBadgeBackgroundColor({ color: "#b3261e" });
void chrome.alarms.create("days left", { periodInMinutes: 60 });
chrome.alarms.onAlarm.addListener(() => void showDaysLeft());
chrome.runtime.onStartup.addListener(() => void showDaysLeft());
onChange("cases", () => void showDaysLeft());

chrome.action.onClicked.addListener((tab) => {
  const web = /^https?:/.test(tab.url ?? "");
  const onFoxhound = tab.url?.startsWith("https://foxhoundapp.com/");
  // Both calls spend the click, so neither waits: the picture first, before the panel narrows the page.
  const picture =
    web && !onFoxhound ? chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }) : null;
  void openPanel({ windowId: tab.windowId });
  if (picture) void keep(tab, picture);
  // A click on a page that shows nothing yet gives no access to it, not even its address, and only another click can.
  else void setState({ notice: web ? null : tab.status === "loading" ? NOT_DRAWN : NO_PICTURE });
});

/** Chrome's refusal in the moment before a new page reaches the screen, when there is nothing to copy. */
const notDrawn = (error: unknown) => String(error).includes("image readback failed");

/** The picture, and the tab as it was then. A page not on the screen yet is tried again for 12 seconds, while the merchant stays on it. */
async function drawn(tab: chrome.tabs.Tab, picture: Promise<string>) {
  for (let left = 20; ; left--) {
    try {
      return { tab, picture: await picture };
    } catch (error) {
      if (!left || !notDrawn(error)) throw error;
      // Chrome allows two pictures a second.
      await new Promise((resolve) => setTimeout(resolve, 600));
      tab = await chrome.tabs.get(tab.id!);
      // The click covers this tab only, and Chrome hides its address once it moves to another site.
      if (!tab.active || !tab.url) throw error;
      picture = chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    }
  }
}

async function keep(clicked: chrome.tabs.Tab, first: Promise<string>) {
  try {
    const { tab, picture } = await drawn(clicked, first);
    const image = await (await fetch(picture)).blob();
    const bitmap = await createImageBitmap(image);
    const { width } = bitmap;
    bitmap.close();
    const id = crypto.randomUUID();
    await update("captures", id, () => ({
      id,
      caseId: null,
      kind: null,
      // A search or a sign-in link can carry private details, and this is printed on the evidence.
      url: (tab.url ?? "").replace(/[?#].*/, ""),
      title: tab.title ?? "",
      takenAt: Date.now(),
      note: "",
      image,
      scale: tab.width ? width / tab.width : 1,
    }));
    await setState({ notice: null });
  } catch (error) {
    await setState({ notice: notDrawn(error) ? NOT_DRAWN : NO_PICTURE });
  }
}

/** Gives the dispute page the files waiting for it. */
async function deliver(caseId: string) {
  const waiting = await read("cases", caseId);
  for (const file of waiting?.outbox ?? []) pages.get(caseId)?.postMessage({ file });
}

// Chrome's page connects itself. Firefox's comes through page-link.ts, the extension's own script in that page: only
// other extensions reach its onConnectExternal.
const { onConnect, onConnectExternal } = chrome.runtime;
(chrome.sidePanel ? onConnectExternal : onConnect).addListener((port) => {
  if (port.name !== CAPTURE_PORT) return port.disconnect();
  let caseId = "";
  port.onDisconnect.addListener(() => {
    if (pages.get(caseId) === port) pages.delete(caseId);
  });
  port.onMessage.addListener((message: PageMessage) => {
    void (async () => {
      if (message.type === "dispute") {
        const { dispute, held, start } = message;
        caseId = dispute.id;
        pages.set(caseId, port);
        // Chrome passes the button's press along, and only this call can spend it.
        if (start && port.sender?.tab?.id) openPanel({ tabId: port.sender.tab.id }).catch(() => {});
        await update("cases", caseId, (row) =>
          row || start
            ? {
                ...row,
                ...dispute,
                held,
                // The merchant may have uploaded a refused file by hand.
                refused: (row?.refused ?? []).filter((r) => !held.includes(r.kind)),
                // A file that landed before the page could say so.
                outbox: (row?.outbox ?? []).filter((f) => !held.includes(f.kind)),
                // The port's own address is the one the tab first loaded, which may be another page.
                url: `${new URL(port.sender!.url!).origin}/disputes/${encodeURIComponent(dispute.id)}`,
              }
            : undefined,
        );
        if (start) await setState({ activeCase: caseId, notice: null });
        port.postMessage({ ready: true });
        await deliver(caseId);
        return;
      }
      await update("cases", caseId, (row) => {
        const file = row?.outbox.find((f) => f.id === message.id);
        if (!row || !file) return undefined;
        const outbox = row.outbox.filter((f) => f !== file);
        return message.type === "saved"
          ? { ...row, outbox, held: [...new Set([...row.held, file.kind])] }
          : {
              ...row,
              outbox,
              refused: [...row.refused, { kind: file.kind, message: message.message }],
            };
      });
    })();
  });
});

// The panel asks for its files to go to the dispute: to the open page, or to a new tab, which asks for them once it loads.
chrome.runtime.onMessage.addListener((message: { deliver: string }) => {
  void (async () => {
    const tab = pages.get(message.deliver)?.sender?.tab;
    if (tab?.id) {
      try {
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return await deliver(message.deliver);
      } catch {
        // The page closed a moment ago.
      }
    }
    const waiting = await read("cases", message.deliver);
    if (waiting?.url) await chrome.tabs.create({ url: waiting.url });
  })();
});
