import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { Button } from "capsomer/react/button";
import { Status } from "capsomer/react/status";
import {
  captureUpload,
  type CaptureDispute,
  type CaptureFile,
  type PageMessage,
} from "~/lib/disputes/capture-link";
import { openCapturePort, type CapturePort } from "~/lib/disputes/capture-port";
import type { EvidenceFileKind } from "~/lib/disputes/evidence-files";
import type { action } from "~/routes/app/disputes/detail";

type Extension = "unknown" | "missing" | "ready";

/** "Capture evidence": hands the dispute to the capture extension (extension/) and uploads the files it sends back. Drawn only in a desktop Chrome, or a Firefox that has the extension. A locked dispute draws nothing and still answers, so a file sent to it comes back refused with the reason. */
export function CaptureEvidence({
  extensionId,
  dispute,
  held,
  editable,
}: {
  extensionId: string;
  dispute: CaptureDispute;
  held: EvidenceFileKind[];
  editable: boolean;
}) {
  const [extension, setExtension] = useState<Extension>("unknown");
  const [started, setStarted] = useState(false);
  const [queue, setQueue] = useState<CaptureFile[]>([]);
  const port = useRef<CapturePort>(null);
  const uploading = useRef<string>(null);
  /** Said while the port was down. */
  const unsent = useRef<PageMessage[]>([]);
  /** What became of each file, for one the extension sends twice. */
  const answers = useRef(new Map<string, PageMessage>());
  const upload = useFetcher<typeof action>();
  const disputeJson = JSON.stringify({ type: "dispute", dispute, held, start: false });
  const hello = useRef(disputeJson);

  function say(message: PageMessage) {
    if (port.current) port.current.postMessage(message);
    else unsent.current.push(message);
  }

  useEffect(() => {
    const firefox = navigator.userAgent.includes("Firefox/");
    if (!(window.chrome || firefox) || /Android/.test(navigator.userAgent)) return;
    let closed = false;
    function connect() {
      if (closed || port.current || document.hidden) return;
      const opened = openCapturePort(extensionId, {
        message(message) {
          if ("ready" in message) return setExtension("ready");
          const { file } = message;
          const answer = answers.current.get(file.id);
          if (answer) return port.current?.postMessage(answer);
          setQueue((q) => (q.some((f) => f.id === file.id) ? q : [...q, file]));
        },
        closed(missing) {
          port.current = null;
          if (missing) return setExtension("missing");
          // The browser stops an idle extension and its ports; the page opens a new one.
          setTimeout(connect, 500);
        },
      });
      if (!opened) return setExtension("missing");
      port.current = opened;
      opened.postMessage(JSON.parse(hello.current));
      for (const message of unsent.current.splice(0)) opened.postMessage(message);
    }
    /** The browser closes the port of a page it keeps for the Back button, and does not say so. */
    function restored(event: PageTransitionEvent) {
      if (!event.persisted) return;
      port.current?.disconnect();
      port.current = null;
      connect();
    }
    connect();
    window.addEventListener("pageshow", restored);
    document.addEventListener("visibilitychange", connect);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", connect);
      window.removeEventListener("pageshow", restored);
      port.current?.disconnect();
      port.current = null;
    };
  }, [extensionId]);

  // The files on the dispute changed: the extension's list follows.
  useEffect(() => {
    hello.current = disputeJson;
    port.current?.postMessage(JSON.parse(disputeJson));
  }, [disputeJson]);

  const current = queue[0];
  const { state, data, submit } = upload;
  useEffect(() => {
    if (!current || state !== "idle") return;
    if (uploading.current !== current.id) {
      uploading.current = current.id;
      void submit(captureUpload(current), {
        method: "post",
        action: `/disputes/${encodeURIComponent(dispute.id)}`,
        encType: "multipart/form-data",
      });
      return;
    }
    const answer: PageMessage =
      data && "fileOutcome" in data && data.fileOutcome === "uploaded"
        ? { type: "saved", id: current.id }
        : {
            type: "refused",
            id: current.id,
            message: data && "error" in data ? String(data.error) : "Upload failed.",
          };
    answers.current.set(current.id, answer);
    say(answer);
    setQueue((q) => q.slice(1));
  }, [current, state, data, submit, dispute.id]);

  if (extension === "unknown" || !editable) return null;
  return (
    <div className="cap-cluster fh-mb-5-5" data-gap="4">
      {extension === "missing" ? (
        <a
          className="cap-btn"
          data-size="sm"
          href={`https://chromewebstore.google.com/detail/${extensionId}`}
          target="_blank"
          rel="noreferrer"
        >
          Get the capture extension
        </a>
      ) : (
        <Button
          type="button"
          size="sm"
          onClick={() => {
            say({ type: "dispute", dispute, held, start: true });
            setStarted(true);
          }}
        >
          Capture evidence
        </Button>
      )}
      <span role="status" className="fh-tiny">
        {current ? (
          <Status tone="info" running>
            Adding files
          </Status>
        ) : started ? (
          "Open the page with your evidence, then click the Foxhound icon in the toolbar."
        ) : null}
      </span>
    </div>
  );
}
