import type { PocketActChange } from "../../src/api-types.ts";
import {
	CHECK,
	fenced,
	firstWords,
	type PreviewRow,
	previewRows,
} from "../../src/pocket/preview.ts";
import { translate as t } from "./messages.ts";
import { changesBetween, linesAfter, type Words } from "./pocket-merge.ts";
import type { Paper } from "./pocket-paper.ts";
import { unticked } from "./pocket-undo.ts";

// What a card in the chat shows of a note: some of its lines, and what a knight changed of them.

/** A row of the wall's preview, with the line of the body it draws. */
export interface PaperRow {
	line: number;
	row: PreviewRow;
	/** Its box can be ticked. */
	ticks: boolean;
}

/** The most rows a card shows. */
export const MOST = 6;

export function paperRows(body: string): PaperRow[] {
	const lines = body.split("\n");
	const inFence = fenced(lines);
	return lines.flatMap((text, line): PaperRow[] => {
		if (inFence[line])
			return inFence[line - 1]
				? []
				: [{ line, row: { kind: "block" }, ticks: false }];
		const [row] = previewRows(text, 1).rows;
		return row
			? [{ line, row, ticks: row.kind === "check" && CHECK.test(text) }]
			: [];
	});
}

/** The first row a card shows: the top, unless the first change stands below what fits. */
export function startOf(
	rows: readonly PaperRow[],
	changed: ReadonlySet<number>,
): number {
	const first = rows.findIndex(({ line }) => changed.has(line));
	return first < MOST ? 0 : Math.min(first, rows.length - MOST);
}

/** The lines of the body as it is now that the acts wrote, or stand where they took some away. */
export function changedLines(
	changes: readonly PocketActChange[],
	body: string,
): Set<number> {
	const found = new Set<number>();
	for (const { before, after } of changes) {
		if (before?.body === undefined || after?.body === undefined) continue;
		const to = linesAfter(after.body, body);
		for (const { at, put } of changesBetween(before.body, after.body))
			for (let n = 0; n < Math.max(put.length, 1); n += 1) {
				const line = to[at + n];
				if (line !== undefined) found.add(line);
			}
	}
	return found;
}

/** A text before and after; one side is missing for a paragraph that came or went. */
export type Pair = readonly [string | undefined, string | undefined];

/** One text over several acts, joined where nobody wrote on it between two of them. */
function spans(
	changes: readonly PocketActChange[],
	field: "title" | "body",
): [string, string][] {
	const all: [string, string][] = [];
	for (const { before, after } of changes) {
		const [from, to] = [before?.[field], after?.[field]];
		if (from === undefined || to === undefined) continue;
		const last = all.at(-1);
		if (last?.[1] === from) last[1] = to;
		else all.push([from, to]);
	}
	return all.filter(([from, to]) => from !== to);
}

/** What the acts changed: the titles, and the paragraphs, each as it was and as it became. */
export function changePairs(changes: readonly PocketActChange[]): {
	titles: Pair[];
	paragraphs: Pair[];
} {
	return {
		titles: spans(changes, "title"),
		paragraphs: spans(changes, "body").flatMap(([from, to]) =>
			changesBetween(from, to).flatMap(({ cut, put }) =>
				Array.from(
					{ length: Math.max(cut.length, put.length) },
					(_, n): Pair => [cut[n], put[n]],
				),
			),
		),
	};
}

/** Whether the words are not as the acts left them; a tick is no change of the words. */
export function movedOn(
	changes: readonly PocketActChange[],
	{ title, body }: Words,
): boolean {
	const left = (field: "title" | "body") =>
		changes.findLast(({ after }) => after?.[field] !== undefined)?.after?.[
			field
		];
	const [was, wrote] = [left("title"), left("body")];
	return (
		(was !== undefined && was !== title) ||
		(wrote !== undefined && unticked(wrote) !== unticked(body))
	);
}

const NAME = 14;
/** What a line calls a note: its title, or its first words. */
export function nameOf({ title, body }: Pick<Paper, "title" | "body">): string {
	if (title.trim()) return title.trim();
	const words = [...firstWords(body)];
	if (!words.length) return t("Empty note");
	return words.length > NAME
		? `${words.slice(0, NAME).join("")}…`
		: words.join("");
}
