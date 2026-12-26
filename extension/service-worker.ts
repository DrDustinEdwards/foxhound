/// <reference types="chrome" />
import { CAPTURE_PORT, type PageMessage } from "~/lib/disputes/capture-link";
import { showDaysLeft } from "./days-left";
import { onChange, read, setState, update } from "./store";

const NO_PICTURE = "Chrome does not allow a picture of this page.";

/** The open dispute pages, by dispute. A page opens a new port whenever Chrome stops this worker. */
const pages = new Map<string, chrome.runtime.Port>();

// Chrome drops the days on the icon when it closes, so each of these starts this worker, which draws them again.
void showDaysLeft();
void chrome.action.setBadgeBackgroundColor({ color: "#b3261e" });
void chrome.alarms.create("days left", { periodInMinutes: 60 });
chrome.alarms.onAlarm.addListener(() => void showDaysLeft());
chrome.runtime.onStartup.addListener(() => {});
onChange("cases", () => void showDaysLeft());

chrome.action.onClicked.addListener((tab) => {
  const web = /^https?:/.test(tab.url ?? "");
  const onFoxhound = tab.url?.startsWith("https://foxhoundapp.com/");
  // Both calls spend the click, so neither waits: the picture first, before the panel narrows the page.
  const picture =
    web && !onFoxhound ? chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }) : null;
  void chrome.sidePanel.open({ windowId: tab.windowId });
  if (picture) void keep(tab, picture);
  else void setState({ notice: web ? null : NO_PICTURE });
});

async function keep(tab: chrome.tabs.Tab, picture: Promise<string>) {
  try {
    const image = await (await fetch(await picture)).blob();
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
  } catch {
    await setState({ notice: NO_PICTURE });
  }
}

/** Gives the dispute page the files waiting for it. */
async function deliver(caseId: string) {
  const waiting = await read("cases", caseId);
  for (const file of waiting?.outbox ?? []) pages.get(caseId)?.postMessage({ file });
}

chrome.runtime.onConnectExternal.addListener((port) => {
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
        if (start && port.sender?.tab?.id)
          chrome.sidePanel.open({ tabId: port.sender.tab.id }).catch(() => {});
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
                url: `${port.sender?.origin}/disputes/${encodeURIComponent(dispute.id)}`,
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
