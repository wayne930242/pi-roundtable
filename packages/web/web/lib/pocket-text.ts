import { listPreview } from "./list-preview.ts";

// A note's body is one Markdown text whose bytes are the person's. The editor shows it as blocks of
// whole lines and puts back only the characters that were changed.

/** Lines `from` up to `to`, written in one field; the items of a list have a field each. */
export type Block =
	| { kind: "text"; from: number; to: number; text: string }
	| {
			kind: "check";
			from: number;
			to: number;
			text: string;
			done: boolean;
			/** How many characters of the line stand before the text. */
			lead: number;
	  };

const CHECK = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\](\s)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** What stands before the text of a list's item with a box; nothing for any other line. */
export const itemLead = (line: string): string => CHECK.exec(line)?.[0] ?? "";

const bare = (line: string) => (line.endsWith("\r") ? line.slice(0, -1) : line);
/** What a text field makes of line ends. */
const shown = (raw: string) => raw.replace(/\r\n?/g, "\n");

/** Whether each line stands in a fenced block, its fences included. */
function fenced(lines: readonly string[]): boolean[] {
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

/**
 * The body as the fields that write it. `cuts` names paragraphs something stands under: the text is
 * split there and stays the same. A body that ends in a list has an empty field after it, of no line.
 */
export function blocksOf(
	body: string,
	cuts: ReadonlySet<number> = new Set(),
): Block[] {
	const lines = body.split("\n");
	const inFence = fenced(lines);
	const blocks: Block[] = [];
	let from = 0;
	const close = (to: number) => {
		if (to > from)
			blocks.push({
				kind: "text",
				from,
				to,
				text: shown(bare(lines.slice(from, to).join("\n"))),
			});
		from = to;
	};
	lines.forEach((line, at) => {
		const check = inFence[at] ? null : CHECK.exec(line);
		if (check) {
			close(at);
			const lead = check[0].length;
			blocks.push({
				kind: "check",
				from: at,
				to: at + 1,
				text: shown(bare(line).slice(lead)),
				done: check[2] !== " ",
				lead,
			});
			from = at + 1;
		} else if (cuts.has(at)) close(at + 1);
	});
	close(lines.length);
	if (blocks.at(-1)?.kind !== "text")
		blocks.push({
			kind: "text",
			from: lines.length,
			to: lines.length,
			text: "",
		});
	return blocks;
}

/** `raw` with what was typed into a field that showed it: every character left alone keeps its bytes. */
export function retype(raw: string, value: string): string {
	if (!raw.includes("\r")) return value;
	const old = shown(raw);
	const shorter = Math.min(old.length, value.length);
	let head = 0;
	while (head < shorter && old[head] === value[head]) head += 1;
	let tail = 0;
	while (
		tail < shorter - head &&
		old[old.length - 1 - tail] === value[value.length - 1 - tail]
	)
		tail += 1;
	const place = (shownAt: number) => {
		let at = 0;
		for (let n = 0; n < shownAt; n += 1)
			at += raw[at] === "\r" && raw[at + 1] === "\n" ? 2 : 1;
		return at;
	};
	const typed = value.slice(head, value.length - tail);
	return (
		raw.slice(0, place(head)) +
		(raw.includes("\r\n") ? typed.replaceAll("\n", "\r\n") : typed) +
		raw.slice(place(old.length - tail))
	);
}

/** A place in the body: a line, and a character of it. */
export interface Caret {
	line: number;
	column: number;
}
export interface Edit {
	body: string;
	/** Where the caret goes when the fields themselves changed. */
	caret?: Caret;
}

const within = (lines: string[], from: number, to: number, next: string[]) =>
	[...lines.slice(0, from), ...next, ...lines.slice(to)].join("\n");

/** The next item's marker: the same one, unticked, a number one higher. */
const nextLead = (line: string, lead: number, n: number) =>
	line
		.slice(0, lead)
		.replace(/\d+/, (count) => String(Number(count) + n))
		.replace(/\[[xX]\]/, "[ ]");

/** What typing `value` into a block's field makes of the body, with the caret at `at` in the field. */
export function typeInto(
	body: string,
	block: Block,
	value: string,
	at = value.length,
): Edit {
	const lines = body.split("\n");
	const before = value.slice(0, at).split("\n");
	const caret = {
		line: block.from + before.length - 1,
		column: before.at(-1)?.length ?? 0,
	};
	if (block.kind === "text") {
		// The empty field under a list: its first character starts a line of its own.
		if (block.to === block.from)
			return value ? { body: `${body}\n${value}`, caret } : { body };
		const raw = lines.slice(block.from, block.to).join("\n");
		const end = block.to < lines.length && raw.endsWith("\r") ? "\r" : "";
		const next = retype(end ? raw.slice(0, -1) : raw, value) + end;
		return { body: within(lines, block.from, block.to, [next]), caret };
	}
	const line = lines[block.from] ?? "";
	const end = line.endsWith("\r") ? "\r" : "";
	const parts = value.split("\n");
	if (parts.length > 1 && !block.text && !value.trim())
		return {
			body: within(lines, block.from, block.to, [end]),
			caret: { line: block.from, column: 0 },
		};
	const next = parts.map((part, n) =>
		n === 0
			? line.slice(0, block.lead) + part + end
			: nextLead(line, block.lead, n) + part + end,
	);
	return {
		body: within(lines, block.from, block.to, next),
		caret: {
			line: caret.line,
			column:
				caret.column +
				(before.length > 1
					? nextLead(line, block.lead, before.length - 1).length
					: block.lead),
		},
	};
}

/** Backspace at the start of a field: an item becomes a line, and a line joins the one above it. */
export function joinUp(body: string, block: Block): Edit | undefined {
	const lines = body.split("\n");
	if (block.kind === "check") {
		const line = lines[block.from] ?? "";
		return {
			body: within(lines, block.from, block.to, [line.slice(block.lead)]),
			caret: { line: block.from, column: 0 },
		};
	}
	const above = lines[block.from - 1];
	if (above === undefined) return undefined;
	const head = bare(above);
	const caret = { line: block.from - 1, column: head.length };
	return block.from === block.to
		? { body, caret }
		: {
				body: within(lines, block.from - 1, block.from + 1, [
					head + (lines[block.from] ?? ""),
				]),
				caret,
			};
}

/** Ticks or unticks the item on a line. */
export function tick(body: string, line: number): string {
	const lines = body.split("\n");
	lines[line] = (lines[line] ?? "").replace(CHECK, (_all, lead, mark, gap) =>
		[lead, `[${mark === " " ? "x" : " "}]`, gap].join(""),
	);
	return lines.join("\n");
}

/** Makes the lines of the caret an item of a list, or an item a line; with no caret a new item at the end. */
export function toggleItem(body: string, caret: Caret | undefined): Edit {
	const lines = body.split("\n");
	if (!caret) {
		const last = lines.length - 1;
		const fresh = lines[last]?.trim() ? last + 1 : last;
		lines[fresh] = `- [ ] ${fresh > last ? "" : (lines[last] ?? "").trim()}`;
		return {
			body: lines.join("\n"),
			caret: { line: fresh, column: lines[fresh]?.length ?? 0 },
		};
	}
	const line = lines[caret.line] ?? "";
	const lead = CHECK.exec(line)?.[0].length;
	const put = lead
		? 0
		: (/^(\s*(?:[-*+]|\d+[.)])\s+)?/.exec(line)?.[0].length ?? 0);
	lines[caret.line] = lead ? line.slice(lead) : `- [ ] ${line.slice(put)}`;
	return {
		body: lines.join("\n"),
		caret: {
			line: caret.line,
			column: Math.max(0, caret.column + (lead ? -lead : 6 - put)),
		},
	};
}

/** The line of the item that is the `n`th drawn one: a fenced block's items are its own. */
export function itemLine(body: string, n: number): number | undefined {
	return blocksOf(body).filter((block) => block.kind === "check")[n]?.from;
}

const LINK = /https?:\/\/[^\s<>"'`）」』】、。，；！？]+/g;
const trimmed = (url: string) => {
	const end = url.replace(/[.,;:!?*_~]+$/, "");
	return end.endsWith(")") && !end.includes("(") ? end.slice(0, -1) : end;
};
/** The web addresses a body names, each once. */
export function linksOf(body: string): string[] {
	return [
		...new Set(
			[...body.matchAll(LINK)]
				.map(([url]) => trimmed(url))
				.filter((url) => URL.canParse(url)),
		),
	];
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
