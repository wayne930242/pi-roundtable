import { linesAfter, moveCaret } from "./pocket-merge.ts";
import type { Block, Caret } from "./pocket-text.ts";

// The body of a note is written in several native fields, one for each block. A field is the
// element its caret, its input method and its undo live in, so a change of the text must reach the
// field that shows it and never put another one in its place.

/** The fields of a body: each block with a name that follows its lines from one text to the next. */
export interface Fields {
	body: string;
	blocks: readonly Block[];
	names: readonly number[];
}

let last = 0;
const another = () => {
	last += 1;
	return last;
};

/** Whether a line is the block's. The field under a list stands at the end, on no line of its own. */
const has = ({ from, to }: Block, line: number) =>
	line >= from && line < Math.max(to, from + 1);

/**
 * Names the blocks of `body`: one keeps the name of the block its lines stood in, the one written in
 * first. Where that one is cut in two, its name goes with `line`, the line of the caret.
 */
export function nameFields(
	before: Fields | undefined,
	body: string,
	blocks: readonly Block[],
	writing: number | undefined,
	line?: number,
): Fields {
	const to = before ? linesAfter(before.body, body) : [];
	const held = blocks.map((block) =>
		(before?.names ?? []).filter((_name, n) => {
			const old = before?.blocks[n];
			return (
				old !== undefined &&
				to
					.slice(old.from, Math.max(old.to, old.from + 1))
					.some((one) => one !== undefined && has(block, one))
			);
		}),
	);
	const written =
		line !== undefined && writing !== undefined
			? blocks.findIndex(
					(block, n) => has(block, line) && held[n]?.includes(writing),
				)
			: -1;
	const taken = new Set<number>();
	const names = blocks.map((_block, n) => {
		const free = (held[n] ?? []).filter(
			(one) =>
				!taken.has(one) &&
				(one !== writing || written < 0 || n === written),
		);
		const name = free.find((one) => one === writing) ?? free[0] ?? another();
		taken.add(name);
		return name;
	});
	return { body, blocks, names };
}

/** Puts `text` in a field, with its caret or selection still at the same words; a field that shows it already is left alone. */
export function putText(node: HTMLTextAreaElement, text: string): void {
	const old = node.value;
	if (old !== text) {
		const { selectionStart, selectionEnd } = node;
		node.value = text;
		if (document.activeElement === node)
			node.setSelectionRange(
				moveCaret(old, text, selectionStart),
				moveCaret(old, text, selectionEnd),
			);
	}
	grow(node);
}

const grows = () =>
	typeof CSS !== "undefined" &&
	CSS.supports?.("field-sizing", "content") === true;

/** A field is as tall as its text; browsers that do not size it by themselves are helped. */
export function grow(node: HTMLTextAreaElement): void {
	if (grows()) return;
	node.style.height = "auto";
	node.style.height = `${node.scrollHeight}px`;
}

/** Stands the caret in a field, which takes the focus if another had it. */
export function putCaret(node: HTMLTextAreaElement, at: number): void {
	if (document.activeElement !== node) node.focus();
	if (node.selectionStart !== at || node.selectionEnd !== at)
		node.setSelectionRange(at, at);
}

/** The place in the body of a caret that stands at `at` in a field. */
export function caretOf(
	{ blocks, names }: Fields,
	name: number | undefined,
	at: number,
): Caret | undefined {
	const block = blocks[names.indexOf(name ?? -1)];
	if (!block) return undefined;
	const above = block.text.slice(0, at).split("\n");
	return {
		line: block.from + above.length - 1,
		column:
			(above.at(-1)?.length ?? 0) + (block.kind === "check" ? block.lead : 0),
	};
}

/** Where a caret of `old` stands in `next`: among the same words, wherever they went. */
export function carryCaret(old: string, next: string, caret: Caret): Caret {
	if (old === next) return caret;
	const lines = old.split("\n");
	// The field under a list has no line, and stays under it.
	if (caret.line >= lines.length)
		return { line: next.split("\n").length, column: 0 };
	const start = lines
		.slice(0, caret.line)
		.reduce((sum, text) => sum + text.length + 1, 0);
	const before = next
		.slice(0, moveCaret(old, next, start + caret.column))
		.split("\n");
	return { line: before.length - 1, column: before.at(-1)?.length ?? 0 };
}

/** Which field a caret of the body stands in, and where in it. */
export function placeOf(
	{ blocks, names }: Fields,
	{ line, column }: Caret,
): { name: number; at: number } | undefined {
	const n = blocks.findIndex((one) => has(one, line));
	const block = blocks[n];
	const name = names[n];
	if (!block || name === undefined) return undefined;
	if (block.kind === "check")
		return { name, at: Math.max(0, column - block.lead) };
	const above = block.text.split("\n").slice(0, line - block.from);
	return {
		name,
		at: above.reduce((sum, text) => sum + text.length + 1, 0) + column,
	};
}
