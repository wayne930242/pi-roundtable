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

/** Names the blocks of `body`: one keeps the name of the block its lines stood in, the one written in first. */
export function nameFields(
	before: Fields | undefined,
	body: string,
	blocks: readonly Block[],
	writing: number | undefined,
): Fields {
	const to = before ? linesAfter(before.body, body) : [];
	const taken = new Set<number>();
	const names = blocks.map((block) => {
		const held =
			before?.names.filter((name, n) => {
				const old = before.blocks[n];
				if (!old || taken.has(name)) return false;
				// The field under a list stands at the end, on no line of its own.
				const lines = to.slice(old.from, Math.max(old.to, old.from + 1));
				return lines.some(
					(line) =>
						line !== undefined &&
						line >= block.from &&
						line < Math.max(block.to, block.from + 1),
				);
			}) ?? [];
		const name = held.find((one) => one === writing) ?? held[0] ?? another();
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

/** Which field a caret of the body stands in, and where in it. */
export function placeOf(
	{ blocks, names }: Fields,
	{ line, column }: Caret,
): { name: number; at: number } | undefined {
	const n = blocks.findIndex(
		({ from, to }) => line >= from && line < Math.max(to, from + 1),
	);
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
