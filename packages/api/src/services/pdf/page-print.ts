/**
 * A web page as a PDF, printed by the pod's own headless browser (Compose
 * service `page-render`), never by Stirling: Stirling's HTML route drops every
 * `<style>` before it prints, so no page kept its design. What the browser is
 * asked, and how the page is kept from running or reaching anything, is
 * `printRequest` (`@synap-core/markdown-core/made-page`).
 *
 * The service holds one page at a time and stops at 15 s; a full queue or a
 * stop there is "not answering now" (transient), as for the other engine.
 */
import {
  afterDoctype,
  printRequest,
  type PageSettings,
} from "@synap-core/markdown-core/made-page";
import {
  buildPrintedPageCsp,
  CELL_FRAME_MAX_BYTES,
} from "@synap-core/types/cell-bridge";
import { pdfText } from "./copy.js";
import { pageRenderBaseUrl } from "./engine-config.js";
import { PDF_REFUSAL_CODES } from "./refusal-codes.js";
import {
  engineDownRefusal,
  engineErrorDetail,
  engineOffRefusal,
  PROBE_TIMEOUT_MS,
  readCapped,
  refuse,
  sniffOutput,
  transportRefusal,
  type PdfEngineState,
  type StirlingDeps,
  type StirlingResult,
} from "./stirling-client.js";

/** Its own 15 s, and a turn behind another page. */
export const PAGE_PRINT_TIMEOUT_MS = 60_000;

/**
 * One browser prints everybody's pages and draws the page pictures, one at a
 * time. So a person has one PDF in the making, and so many in a while: the
 * others always get a turn. Held in this process, as the browser is one too.
 */
const PRINTS_IN_WINDOW = 12;
const PRINT_WINDOW_MS = 5 * 60_000;
const printing = new Set<string>();
const recent = new Map<string, number[]>();

function takeTurn(userId: string): void {
  const now = Date.now();
  const mine = (recent.get(userId) ?? []).filter(
    (at) => now - at < PRINT_WINDOW_MS
  );
  if (printing.has(userId) || mine.length >= PRINTS_IN_WINDOW) {
    throw refuse(
      pdfText("pdf.refusal.too_many_pages"),
      "transient",
      PDF_REFUSAL_CODES.engineDown
    );
  }
  recent.set(userId, [...mine, now]);
  printing.add(userId);
}

/** `off` = not configured; `down` = configured and not answering. */
export async function probePageRender(
  deps: Pick<StirlingDeps, "fetch"> = {}
): Promise<PdfEngineState> {
  const base = pageRenderBaseUrl();
  if (!base) return "off";
  try {
    const res = await (deps.fetch ?? fetch)(`${base}/pressure`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: "error",
    });
    await res.body?.cancel().catch(() => undefined);
    return res.ok ? "ok" : "down";
  } catch {
    return "down";
  }
}

export async function printPage(
  page: {
    html: string;
    title: string;
    /** Null: slides, each its own sheet. */
    paper: PageSettings | null;
  },
  userId: string,
  deps: Pick<StirlingDeps, "fetch"> = {}
): Promise<StirlingResult> {
  const base = pageRenderBaseUrl();
  if (!base) throw engineOffRefusal();
  // The page door's own cap: nothing bigger is sent to a browser of 400 MB.
  if (Buffer.byteLength(page.html) > CELL_FRAME_MAX_BYTES) {
    throw refuse(
      pdfText("pdf.refusal.file_too_large", {
        file: page.title,
        mb: CELL_FRAME_MAX_BYTES / (1024 * 1024),
      }),
      "validation",
      PDF_REFUSAL_CODES.fileTooLarge
    );
  }
  takeTurn(userId);
  try {
    return await askBrowser(base, page, deps);
  } finally {
    printing.delete(userId);
  }
}

async function askBrowser(
  base: string,
  page: Parameters<typeof printPage>[0],
  deps: Pick<StirlingDeps, "fetch">
): Promise<StirlingResult> {
  const request = printRequest(page.html, page.paper, page.title);
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${base}/pdf`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...request,
        html: afterDoctype(
          request.html,
          `<meta http-equiv="Content-Security-Policy" content="${buildPrintedPageCsp()}">`
        ),
      }),
      signal: AbortSignal.timeout(PAGE_PRINT_TIMEOUT_MS),
      redirect: "error",
    });
  } catch (err) {
    throw transportRefusal(err, PAGE_PRINT_TIMEOUT_MS);
  }
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    await res.body?.cancel().catch(() => undefined);
    throw engineDownRefusal();
  }
  if (!res.ok) {
    throw refuse(
      pdfText("pdf.refusal.engine_refused", {
        detail: await engineErrorDetail(res),
      }),
      "provider",
      PDF_REFUSAL_CODES.engineRefused
    );
  }
  const bytes = await readCapped(res, PAGE_PRINT_TIMEOUT_MS);
  return { bytes, mimeType: sniffOutput(bytes, "pdf") };
}
