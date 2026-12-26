import { DISPUTE_EVIDENCE_MAX_TOTAL_BYTES } from "~/lib/constants";
import { evidenceKindLabel } from "~/lib/disputes/evidence-files";
import { pdfOfPages } from "./pdf";
import type { Capture } from "./store";

// A capture as a printed page: what it shows, where and when it was taken, the merchant's note, and the picture.

/** US Letter at 200 dots an inch. */
const WIDTH = 1700;
const HEIGHT = 2200;
const MARGIN = 100;
/** 12 point, the smallest text Stripe asks for. */
const TEXT = 34;
const LINE = 46;

/** Stripe refuses 50 pages or more. */
const MAX_PAGES = 49;

/** The time zone is named, because a bank reads the page somewhere else. */
const TAKEN: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
};

async function draw(capture: Capture): Promise<OffscreenCanvas> {
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.fillStyle = "#000";
  context.textBaseline = "top";
  let y = MARGIN;

  /** Text over as many lines as it needs, a long address broken inside a word, up to `most`. */
  function write(text: string, font: string, most: number) {
    context.font = font;
    let line = "";
    let lines = 0;
    for (const char of text) {
      if (context.measureText(line + char).width > WIDTH - 2 * MARGIN) {
        if (++lines === most) return;
        const space = char === " " ? line.length : line.lastIndexOf(" ") + 1;
        context.fillText(space ? line.slice(0, space) : line, MARGIN, y);
        y += LINE;
        line = space ? line.slice(space) : "";
      }
      line += char;
    }
    context.fillText(line, MARGIN, y);
    y += LINE;
  }

  write(evidenceKindLabel(capture.kind!), `bold ${TEXT + 8}px Arial, sans-serif`, 1);
  y += 10;
  if (capture.note) write(capture.note, `${TEXT}px Arial, sans-serif`, 8);
  write(capture.url, `${TEXT}px Arial, sans-serif`, 3);
  write(
    `Captured ${new Date(capture.takenAt).toLocaleString("en-US", TAKEN)}`,
    `${TEXT}px Arial, sans-serif`,
    1,
  );
  y += 30;

  const image = await createImageBitmap(capture.image);
  const fit = Math.min((WIDTH - 2 * MARGIN) / image.width, (HEIGHT - MARGIN - y) / image.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, MARGIN, y, image.width * fit, image.height * fit);
  context.strokeStyle = "#999";
  context.lineWidth = 2;
  context.strokeRect(MARGIN, y, image.width * fit, image.height * fit);
  return canvas;
}

/** One PDF for each group of captures, at the best picture quality that keeps them all within Stripe's limit. Throws the line to show when they cannot fit. */
export async function buildPdfs(groups: Capture[][]): Promise<Uint8Array<ArrayBuffer>[]> {
  if (groups.flat().length > MAX_PAGES)
    throw new Error(`Stripe takes ${MAX_PAGES} pages at most. Remove some captures.`);
  const drawn = await Promise.all(groups.map((group) => Promise.all(group.map(draw))));
  for (const quality of [0.92, 0.8, 0.65, 0.5]) {
    const pdfs = await Promise.all(
      drawn.map(async (group) =>
        pdfOfPages(
          await Promise.all(
            group.map(async (canvas) => {
              const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality });
              return {
                jpeg: new Uint8Array(await jpeg.arrayBuffer()),
                width: WIDTH,
                height: HEIGHT,
              };
            }),
          ),
        ),
      ),
    );
    if (pdfs.reduce((sum, pdf) => sum + pdf.length, 0) <= DISPUTE_EVIDENCE_MAX_TOTAL_BYTES)
      return pdfs;
  }
  throw new Error("Stripe takes 4.5 MB at most. Remove some captures or crop them closer.");
}
