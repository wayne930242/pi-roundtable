import { listPreview } from "../list-preview.ts";

// What a card shows of a note's Markdown, in plain words. The page draws it, and the server sorts
// notes without a title by it (`order.ts`).

/** The start of a list's item with a box: its marker, the box and the space after it. */
export const CHECK = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\](\s)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** A line without the carriage return of its end. */
export const bare = (line: string) =>
	line.endsWith("\r") ? line.slice(0, -1) : line;

/** Whether each line stands in a fenced block, its fences included. */
export function fenced(lines: readonly string[]): boolean[] {
	let open: string | undefined;
	return lines.map((line) => {
		const mark = FENCE.exec(line)?.[1];
		if (!open) {
			open = mark;
			return mark !== undefined;
		}
		if (
			mark &&
			mark[0] === open[0] &&
			mark.length >= open.length &&
			line.trim() === mark
		)
			open = undefined;
		return true;
	});
}

/** An address as a person says it. */
export function hostOf(url: string): string {
	const { host, pathname, search } = new URL(url);
	return `${host.replace(/^www\./, "")}${pathname.length > 1 || search ? "/…" : ""}`;
}

/** A row of a card. A block is named by the card and never shows its source. */
export type PreviewRow =
	| { kind: "text"; text: string }
	| { kind: "check"; text: string; done: boolean }
	| { kind: "block" };

const NOISE =
	/^\s*(?:>\s*\[!\w+\]\s*|(?:[-*_]\s*){3,}|<!--.*-->|\[[^\]]+\]:\s.*)$/;

const plain = (line: string) =>
	listPreview(
		line
			.replace(/<\/?[a-z][^<>]*>/gi, "")
			.replace(/(^|[^(])(https?:\/\/[^\s<>()]+)/g, (_all, before, url) =>
				[before, URL.canParse(url) ? hostOf(url) : url].join(""),
			),
	);

/** The rows of a body in turn, with `words` for what a line says. */
function* rowsOf(body: string, words = plain): Generator<PreviewRow> {
	const lines = body.split("\n").map(bare);
	const inFence = fenced(lines);
	for (const [at, line] of lines.entries()) {
		if (inFence[at]) {
			if (!inFence[at - 1]) yield { kind: "block" };
			continue;
		}
		const check = CHECK.exec(`${line} `);
		if (check)
			yield {
				kind: "check",
				text: words(line.slice(check[0].length)),
				done: check[2] !== " ",
			};
		else if (!NOISE.test(line)) {
			const text = words(line);
			if (text) yield { kind: "text", text };
		}
	}
}

/** How many rows a card shows. */
const MOST_ROWS = 8;

/** The first rows of a body in plain words, and how many items of its lists the card leaves out. */
export function previewRows(
	body: string,
	most = MOST_ROWS,
): { rows: PreviewRow[]; left: number } {
	const all = [...rowsOf(body)];
	return {
		rows: all.slice(0, most),
		left: all.slice(most).length,
	};
}

/** The first words a card shows of a body; nothing when it shows none. */
export function firstWords(body: string): string {
	// The server reads them at every save, and a long line of brackets would hold it up.
	const start = (line: string) => plain([...line].slice(0, 1000).join(""));
	let row = 0;
	for (const one of rowsOf(body, start)) {
		if (one.kind !== "block" && one.text) return one.text;
		row += 1;
		if (row === MOST_ROWS) break;
	}
	return "";
}
