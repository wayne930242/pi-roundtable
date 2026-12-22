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

/** The first rows of a body in plain words, and how many items of its lists the card leaves out. */
export function previewRows(
	body: string,
	most = 8,
): { rows: PreviewRow[]; left: number } {
	const lines = body.split("\n").map(bare);
	const inFence = fenced(lines);
	const all: PreviewRow[] = [];
	lines.forEach((line, at) => {
		if (inFence[at]) {
			if (!inFence[at - 1]) all.push({ kind: "block" });
			return;
		}
		const check = CHECK.exec(`${line} `);
		if (check)
			all.push({
				kind: "check",
				text: plain(line.slice(check[0].length)),
				done: check[2] !== " ",
			});
		else if (!NOISE.test(line)) {
			const text = plain(line);
			if (text) all.push({ kind: "text", text });
		}
	});
	return {
		rows: all.slice(0, most),
		left: all.slice(most).length,
	};
}
