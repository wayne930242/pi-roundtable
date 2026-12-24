import { type Comment, type Node, parse, type Token } from "acorn";
import {
	applyEdits,
	commentEdit,
	countedEdits,
	HTML_IN_SCRIPT,
	literalEdits,
} from "./edits.ts";
import type { CodeFault } from "./faults.ts";

/** The newest syntax a part may use: what every browser we serve has read for years. */
const SYNTAX = 2023;
/** Parsed in front of the code, which runs in strict mode; it holds no line of its own. */
const STRICT = '"use strict";';

export type Rebuilt =
	| {
			ok: true;
			js: string;
			/** What the counter is called: a name the code uses nowhere, so it cannot shadow it. */
			tick: string;
	  }
	| { ok: false; fault: CodeFault };

const refuse = (code: CodeFault["code"], say: string, line?: number) =>
	({
		ok: false,
		fault: { code, where: "js", say, ...(line ? { line } : {}) },
	}) as const;
const TOO_DEEP = "The code nests too deeply to be read.";

/**
 * Rebuilds the script of a custom part so that it can stand in the frame's one inline script: a
 * counter in every loop and function, no comment, and no text that HTML would read as the end of
 * it. It works from the positions the parser found, never by a search of the code, and keeps
 * every line where it was, so that an error names the line that was written.
 */
export function rebuildScript(source: string): Rebuilt {
	const text = STRICT + source.replace(/\r\n?/g, "\n");
	const comments: Comment[] = [];
	const tokens: Token[] = [];
	const names = new Set<string>();
	const nodes: { node: Node; depth: number }[] = [];
	/** Every node with its depth, and every name the code uses. */
	const collect = (node: Node, depth: number): void => {
		nodes.push({ node, depth });
		if ("name" in node && typeof node.name === "string") names.add(node.name);
		for (const value of Object.values(node))
			for (const child of Array.isArray(value) ? value : [value])
				if (isNode(child)) collect(child, depth + 1);
	};
	try {
		collect(
			parse(text, {
				ecmaVersion: SYNTAX,
				// As the browser reads it: in a module `<!--` is no comment.
				sourceType: "script",
				allowReturnOutsideFunction: true,
				allowHashBang: false,
				locations: true,
				onComment: comments,
				onToken: tokens,
			}),
			0,
		);
	} catch (error) {
		if (error instanceof RangeError) return refuse("syntax", TOO_DEEP);
		if (!(error instanceof SyntaxError && "loc" in error)) throw error;
		return refuse(
			"syntax",
			`${error.message.replace(/ \(\d+:\d+\)$/, "")}.`,
			(error.loc as { line: number }).line,
		);
	}
	for (const { node } of nodes) {
		const line = node.loc?.start.line;
		if (node.type === "ImportExpression")
			return refuse(
				"module",
				"A part loads no module; import() is refused.",
				line,
			);
		if (node.type === "TaggedTemplateExpression" && holdsHtml(node, text))
			return refuse(
				"closing_text",
				'A tagged template may not hold "<!--", "<script" or "</script"; put the "<" in a value of its own.',
				line,
			);
	}
	let tick = "$tick";
	for (let n = 1; names.has(tick); n += 1) tick = `$tick${n}`;
	const js = applyEdits(text, [
		...comments.map((comment) => commentEdit(comment, text)),
		...tokens.flatMap((token) => literalEdits(token, text)),
		...nodes.flatMap(({ node, depth }) => countedEdits(node, depth, tick)),
	]).slice(STRICT.length);
	if (HTML_IN_SCRIPT.test(js))
		throw new Error("The rebuilt script still holds text that would end it.");
	return { ok: true, js, tick };
}

const isNode = (value: unknown): value is Node =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Partial<Node>).type === "string" &&
	typeof (value as Partial<Node>).start === "number";

/** The tag sees the text as it is written, so an escape in it would change what the code does. */
function holdsHtml(node: Node, text: string): boolean {
	const { quasi } = node as Node & { quasi: { quasis: Node[] } };
	return quasi.quasis.some(({ start, end }) =>
		HTML_IN_SCRIPT.test(text.slice(start, end)),
	);
}
