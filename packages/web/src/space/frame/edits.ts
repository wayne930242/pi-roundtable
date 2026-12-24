import { type Comment, type Node, type Token, tokTypes } from "acorn";

/** A piece of the text replaced by another; an insertion replaces nothing. */
export interface Edit {
	start: number;
	end: number;
	text: string;
	/** Insertions at one place: what closes comes before what opens, and nests as the nodes do. */
	order: number;
}

/** The text with every edit in it. No two may overlap. */
export function applyEdits(text: string, edits: readonly Edit[]): string {
	const sorted = [...edits].sort(
		(a, b) => a.start - b.start || a.order - b.order || a.end - b.end,
	);
	let out = "";
	let at = 0;
	for (const { start, end, text: put } of sorted) {
		if (start < at) throw new Error("Two edits of the script overlap.");
		out += text.slice(at, start) + put;
		at = end;
	}
	return out + text.slice(at);
}

/** Opening text at `at`; of two at one place the outer one stands first. */
const open = (at: number, text: string, depth: number): Edit => ({
	start: at,
	end: at,
	text,
	order: 1 + depth,
});
/** Closing text at `at`; of two at one place the inner one stands first. */
const close = (at: number, text: string, depth: number): Edit => ({
	start: at,
	end: at,
	text,
	order: -1 - depth,
});

type Body = Node & { type: string };
const LOOPS = new Set([
	"ForStatement",
	"ForInStatement",
	"ForOfStatement",
	"WhileStatement",
	"DoWhileStatement",
]);
const FUNCTIONS = new Set([
	"FunctionDeclaration",
	"FunctionExpression",
	"ArrowFunctionExpression",
]);

/** The call of `tick` that a loop or a function starts with; nothing for any other node. */
export function countedEdits(node: Node, depth: number, tick: string): Edit[] {
	const loop = LOOPS.has(node.type);
	if (!loop && !FUNCTIONS.has(node.type)) return [];
	const { body } = node as Node & { body: Body };
	if (body.type === "BlockStatement")
		return [open(body.start + 1, `${tick}();`, depth)];
	// A single statement, or the expression an arrow function answers with.
	const [before, behind] = loop ? [`{${tick}();`, "}"] : [`(${tick}(),`, ")"];
	return [open(body.start, before, depth), close(body.end, behind, depth)];
}

/** A comment leaves a space, or its line breaks: the end of a statement may rest on one. */
export function commentEdit({ start, end }: Comment, text: string): Edit {
	const breaks = text.slice(start, end).match(/[\n\u2028\u2029]/g);
	return { start, end, text: breaks?.join("") ?? " ", order: 0 };
}

const LITERALS = new Set([
	tokTypes.string,
	tokTypes.template,
	tokTypes.invalidTemplate,
	tokTypes.regexp,
]);
/** What HTML looks for inside a script, whatever the script means by it. */
export const HTML_IN_SCRIPT = /<!--|<\/?script/i;

/**
 * Writes one character of such text as an escape, the same in a string, a template and a regular
 * expression, whose `(?<!--)` and `(?<script>)` hold it too. Between operators a space is enough.
 */
export function literalEdits(token: Token, text: string): Edit[] {
	const { start, end } = token;
	if (!LITERALS.has(token.type)) {
		const next = text[end] ?? "";
		return text[end - 1] === "<" && "!/sS".includes(next)
			? [{ start: end, end, text: " ", order: 0 }]
			: [];
	}
	const raw = text.slice(start, end);
	const safe = raw
		.replace(/<!--/g, "<!-\\x2d")
		.replace(/<\/(?=script)/gi, "<\\/")
		.replace(/<(s)(?=cript)/gi, (_all, s: string) =>
			s === "s" ? "<\\u0073" : "<\\u0053",
		);
	return safe === raw ? [] : [{ start, end, text: safe, order: 0 }];
}
