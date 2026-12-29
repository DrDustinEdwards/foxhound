/// <reference types="chrome" />
import { CAPTURE_PORT, type CaptureFile, type PageMessage } from "~/lib/disputes/capture-link";

type ExtensionMessage = { ready: true } | { file: CaptureFile };

export interface CapturePort {
  postMessage: (message: PageMessage) => void;
  disconnect: () => void;
}

interface Heard {
  message: (message: ExtensionMessage) => void;
  /** Closed by the other end; `missing` when no extension was there. */
  closed: (missing: boolean) => void;
}

/** A port to the capture extension (extension/), or null in a browser where it is not installed or cannot run. */
export function openCapturePort(extensionId: string, heard: Heard): CapturePort | null {
  if (navigator.userAgent.includes("Firefox/")) return firefoxPort(heard);
  // Chrome gives a page chrome.runtime only when an installed extension accepts it.
  if (!window.chrome?.runtime?.connect) return null;
  const port = chrome.runtime.connect(extensionId, { name: CAPTURE_PORT });
  port.onMessage.addListener(heard.message);
  port.onDisconnect.addListener(() => heard.closed(Boolean(chrome.runtime.lastError)));
  return port;
}

/** By way of the extension's content script (extension/page-link.ts). With none there, nothing ever answers. One that
 *  arrives later, by an install or an update with the page open, says so, and the page starts over with it. */
function firefoxPort(heard: Heard): CapturePort {
  const { port1, port2 } = new MessageChannel();
  const arrived = new AbortController();
  const closed = () => {
    arrived.abort();
    port1.close();
    heard.closed(false);
  };
  port1.addEventListener("message", ({ data }: MessageEvent<ExtensionMessage | null>) =>
    data === null ? closed() : heard.message(data),
  );
  port1.start();
  window.addEventListener(
    "message",
    (event) => {
      if (event.source === window && event.data === CAPTURE_PORT && event.ports.length === 0)
        closed();
    },
    { signal: arrived.signal },
  );
  window.postMessage(CAPTURE_PORT, window.location.origin, [port2]);
  return {
    postMessage: (message) => port1.postMessage(message),
    disconnect: () => {
      arrived.abort();
      port1.postMessage(null);
      port1.close();
    },
  };
}
