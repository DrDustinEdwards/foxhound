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

/** Some disputes have a lower limit, which Stripe tells only once the files are there (docs.stripe.com/disputes/best-practices). Its own example is 17. */
export const MANY_PAGES = 15;

/** The time zone is named, because a bank reads the page somewhere else. */
const TAKEN: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
};

/** An empty page, written from the top down. */
function newPage() {
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.fillStyle = "#000";
  context.textBaseline = "top";
  let y = MARGIN;

  /** Text over as many lines as it needs, a long address broken inside a word. Past `most` lines it ends in an ellipsis. */
  function write(text: string, most: number, font = `${TEXT}px Arial, sans-serif`) {
    context.font = font;
    const fits = (line: string) => context.measureText(line).width <= WIDTH - 2 * MARGIN;
    const lines: string[] = [];
    for (const paragraph of text.split("\n")) {
      let line = "";
      for (const char of paragraph) {
        if (!fits(line + char)) {
          const space = char === " " ? 0 : line.lastIndexOf(" ") + 1;
          lines.push(space ? line.slice(0, space) : line);
          line = space ? line.slice(space) : "";
          if (char === " ") continue;
        }
        line += char;
      }
      lines.push(line);
    }
    if (lines.length > most) {
      let last = lines[most - 1]!;
      while (!fits(`${last}…`)) last = last.slice(0, -1);
      lines.splice(most - 1, Infinity, `${last}…`);
    }
    for (const line of lines) {
      context.fillText(line, MARGIN, y);
      y += LINE;
    }
  }

  /** Leaves a space, and returns where the next line goes. */
  function skip(space: number) {
    return (y += space);
  }

  async function print(quality: number) {
    const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality });
    return { jpeg: new Uint8Array(await jpeg.arrayBuffer()), width: WIDTH, height: HEIGHT };
  }

  return { context, write, skip, print };
}

const HEADING = `bold ${TEXT + 8}px Arial, sans-serif`;

async function draw(capture: Capture, quality: number) {
  const { context, write, skip, print } = newPage();
  write(evidenceKindLabel(capture.kind!), 1, HEADING);
  skip(10);
  if (capture.note) write(capture.note, 8);
  write(capture.url, 3);
  write(`Captured ${new Date(capture.takenAt).toLocaleString("en-US", TAKEN)}`, 1);
  const y = skip(30);

  const image = await createImageBitmap(capture.image);
  const fit = Math.min((WIDTH - 2 * MARGIN) / image.width, (HEIGHT - MARGIN - y) / image.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, MARGIN, y, image.width * fit, image.height * fit);
  context.strokeStyle = "#999";
  context.lineWidth = 2;
  context.strokeRect(MARGIN, y, image.width * fit, image.height * fit);
  image.close();
  return print(quality);
}

function drawLetter(letter: string, quality: number) {
  const { write, skip, print } = newPage();
  write("Response to the dispute", 1, HEADING);
  skip(10);
  write(new Date().toLocaleDateString("en-US", { dateStyle: "long" }), 1);
  skip(LINE);
  write(letter, Infinity);
  if (skip(0) > HEIGHT - MARGIN)
    throw new Error("The cover letter is longer than one page. Shorten it.");
  return print(quality);
}

/** One PDF for each group of captures, the letter first, at the best picture quality that keeps them all within `room`, the bytes Stripe's limit has left. Throws the line to show when they cannot fit. */
export async function buildPdfs(
  groups: Capture[][],
  room: number,
  letter?: string,
): Promise<Uint8Array<ArrayBuffer>[]> {
  if (groups.flat().length + (letter ? 1 : 0) > MAX_PAGES)
    throw new Error(`Stripe takes ${MAX_PAGES} pages at most. Remove some captures.`);
  for (const quality of [0.92, 0.8, 0.65, 0.5]) {
    const pdfs = [];
    for (const [i, group] of groups.entries()) {
      const pages = letter && i === 0 ? [await drawLetter(letter, quality)] : [];
      // One at a time: a drawn page takes 15 MB of memory until it is a JPEG.
      for (const capture of group) pages.push(await draw(capture, quality));
      pdfs.push(pdfOfPages(pages));
    }
    if (pdfs.reduce((sum, pdf) => sum + pdf.length, 0) <= room) return pdfs;
  }
  throw new Error("Stripe takes 4.5 MB for one dispute. Remove some captures or crop them closer.");
}
