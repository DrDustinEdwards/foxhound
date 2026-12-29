/// <reference types="chrome" />
import { CAPTURE_PORT } from "~/lib/disputes/capture-link";

// Firefox lets no page talk to an extension, so this content script, in Foxhound's own pages, joins the dispute page's
// MessagePort to the extension (openCapturePort in app/lib/disputes/capture-port.ts is the page's end).

window.addEventListener("message", (event) => {
  const [page] = event.ports;
  if (event.source !== window || event.data !== CAPTURE_PORT || !page) return;
  const extension = chrome.runtime.connect({ name: CAPTURE_PORT });
  page.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    // The page says it is leaving, since a closed MessagePort tells the other end nothing.
    if (data === null) extension.disconnect();
    else extension.postMessage(data);
  });
  extension.onMessage.addListener((message: unknown) => page.postMessage(message));
  extension.onDisconnect.addListener(() => page.postMessage(null));
  page.start();
});
// The extension was installed or updated with this page already open.
if (document.readyState !== "loading") window.postMessage(CAPTURE_PORT, window.location.origin);
