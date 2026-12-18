// Node uses PDF.js on the worker's own thread. Import the worker explicitly so the bundled CLI
// never tries to resolve a sibling named "pdf.worker.mjs" at runtime.
import "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { pdfAssets } from "./PdfAssets.ts";

const assets = pdfAssets();

class BinaryDataFactory {
  async fetch({ filename }: { filename: string }) {
    if (!Object.hasOwn(assets, filename)) throw new Error("Unsupported PDF resource");
    return new Uint8Array(Buffer.from(assets[filename]!, "base64"));
  }
}

export async function pdfText(data: Uint8Array, limit: number): Promise<string> {
  const task = getDocument({
    data,
    BinaryDataFactory,
    useWorkerFetch: false,
    useWasm: false,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    if ((await pdf.getPermissions()) !== null) return "";
    let text = "";
    for (let n = 1; n <= pdf.numPages && text.length < limit; n++) {
      if (n > 1) text += "\f";
      const page = await pdf.getPage(n);
      try {
        const { items } = await page.getTextContent();
        for (const item of items) {
          if (!("str" in item)) continue;
          text += item.str.replaceAll("\f", " ").replaceAll("\0", "") + (item.hasEOL ? "\n" : "");
          if (text.length >= limit) break;
        }
      } finally {
        page.cleanup();
      }
    }
    return text.slice(0, limit);
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") return "";
    throw error;
  } finally {
    await task.destroy();
  }
}
