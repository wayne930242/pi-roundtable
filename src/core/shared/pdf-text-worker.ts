import { parentPort, workerData } from "node:worker_threads";
import { getDocumentProxy } from "unpdf";
import type { PDFPageProxy } from "unpdf/pdfjs";

export interface PdfTextBudget {
	pages: number;
	pageChars: number;
	chars: number;
}

/**
 * Extracts a PDF's text off the host's thread (see `pdf-text.ts`): pdf.js parses in the thread that
 * calls it, so a large or crafted file would hold every channel's event loop. It reads pages in
 * order and stops after `pages` pages or once it holds `chars` characters, so the host is given a
 * bounded text, the same for every read of the same bytes. Loaded outside a worker, which is what
 * importing every module of the core does, it does nothing.
 */
const limits = (workerData as { pdfText?: PdfTextBudget } | null)?.pdfText;

/** What the worker answers: the text it read, or that pdf.js could not parse the file. */
export type PdfWorkerAnswer =
	| {
			ok: true;
			totalPages: number;
			pagesRead: number;
			text: string;
			cut: boolean;
	  }
	| { ok: false };

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/** Read in chunks: getTextContent() first collects the entire page, even for a tiny budget. */
async function readPage(page: PDFPageProxy, budget: number) {
	type Chunk = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
	const stream: ReadableStream<Chunk> = page.streamTextContent();
	const reader = stream.getReader();
	let text = "";
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) return { text, cut: false };
			for (const item of value.items) {
				if (!("str" in item)) continue;
				const room = budget - text.length;
				if (item.str.length + Number(item.hasEOL) > room) {
					text += item.str.slice(0, room);
					if (isHighSurrogate(text.charCodeAt(text.length - 1)))
						text = text.slice(0, -1);
					await reader.cancel(new Error("PDF text limit reached"));
					return { text, cut: true };
				}
				text += item.str;
				if (item.hasEOL) text += "\n";
			}
		}
	} finally {
		reader.releaseLock();
	}
}

async function extract(
	bytes: Uint8Array,
	max: PdfTextBudget,
): Promise<PdfWorkerAnswer> {
	const pdf = await getDocumentProxy(bytes);
	try {
		const texts: string[] = [];
		let chars = 0;
		let partialPage = false;
		while (
			texts.length < Math.min(pdf.numPages, max.pages) &&
			chars < max.chars
		) {
			const page = await pdf.getPage(texts.length + 1);
			if (texts.length > 0) chars++; // The separator in join("\n") below.
			const part = await readPage(
				page,
				Math.min(max.pageChars, max.chars - chars),
			);
			texts.push(part.text);
			chars += part.text.length;
			if (part.cut) {
				partialPage = true;
				break;
			}
		}
		// As unpdf's `mergePages` joins pages: whitespace collapsed, line breaks kept, one blank line at most.
		const merged = texts
			.join("\n")
			.replace(/[^\S\n]+/g, " ")
			.replace(/ ?\n ?/g, "\n")
			.replace(/\n{3,}/g, "\n\n");
		return {
			ok: true,
			totalPages: pdf.numPages,
			pagesRead: texts.length,
			text: merged,
			cut: partialPage || texts.length < pdf.numPages,
		};
	} finally {
		await pdf.loadingTask.destroy();
	}
}

if (limits && parentPort) {
	const port = parentPort;
	port.on("message", (bytes: Uint8Array) => {
		extract(bytes, limits).then(
			(answer) => port.postMessage(answer),
			() => port.postMessage({ ok: false } satisfies PdfWorkerAnswer),
		);
	});
}
