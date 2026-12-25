import { type Node, parse } from "acorn";
import { type CheckStep, STEP_KEYS, type Target } from "../check/types.ts";
import { checkCode, type FrameCode } from "../frame/document.ts";
import type { Id, Kind, Literal, PartProps, SpaceDef } from "../types.ts";
import { objectOf } from "./reply.ts";

/** The code of a custom part with its test, as it is kept once it is live. */
export interface Written {
	code: FrameCode;
	tests: CheckStep[];
}
export type ReadCode =
	| { ok: true; written: Written }
	| { ok: false; wrong: string[] };

/** What the test of a part may hold. The instructions read these numbers from here. */
export const TESTS = { steps: 30, text: 200 } as const;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw =>
	value !== null && typeof value === "object" && !Array.isArray(value);
const isLiteral = (value: unknown): value is Literal =>
	typeof value === "string" ||
	typeof value === "boolean" ||
	(typeof value === "number" && Number.isFinite(value));

/**
 * Reads a model's answer as the code of one custom part, and never runs it: layer A for code. What it
 * reads and records has to be what the definition declares, for that is what he was told of.
 */
export function readCode(
	answer: string,
	part: PartProps["Custom"],
	def: SpaceDef,
): ReadCode {
	const raw = objectOf(answer);
	if (!raw)
		return {
			ok: false,
			wrong: ["the answer is not one JSON object, without words around it"],
		};
	const wrong: string[] = [];
	for (const key of Object.keys(raw))
		if (!["html", "css", "js", "tests"].includes(key))
			wrong.push(`there is no key ${JSON.stringify(key.slice(0, 64))}`);
	const text = (key: "html" | "css" | "js") => {
		const value = raw[key];
		if (typeof value === "string") return value;
		wrong.push(`\`${key}\` is required and is text`);
		return "";
	};
	const code = { html: text("html"), css: text("css"), js: text("js") };
	const faults = wrong.length ? [] : checkCode(code);
	const tests = testsOf(raw.tests, part, def, wrong);
	wrong.push(
		...faults.map(
			({ where, say, line }) =>
				`${where}${line === undefined ? "" : ` line ${line}`}: ${say}`,
		),
	);
	// What does not parse names nothing yet.
	if (!wrong.length) wrong.push(...undeclared(code.js, part));
	return wrong.length
		? { ok: false, wrong }
		: { ok: true, written: { code, tests } };
}

function testsOf(
	raw: unknown,
	{ adds = [], changes = [] }: PartProps["Custom"],
	{ kinds }: SpaceDef,
	wrong: string[],
): CheckStep[] {
	if (!Array.isArray(raw) || !raw.length || raw.length > TESTS.steps) {
		wrong.push(`\`tests\` is a list of 1 to ${TESTS.steps} steps`);
		return [];
	}
	const written = new Set([...adds, ...changes]);
	const known = kinds.filter(({ id }) => written.has(id));
	const steps = raw.flatMap((item, index): CheckStep[] => {
		const step = stepOf(item, known);
		if (typeof step !== "string") return [step];
		wrong.push(`\`tests\` ${index}: ${step}`);
		return [];
	});
	for (const [act, ids] of [
		["add", adds],
		["change", changes],
	] as const) {
		const recorded = new Set(
			steps.flatMap((step) =>
				"recorded" in step && step.recorded.do === act
					? step.recorded.kind
					: [],
			),
		);
		for (const id of ids)
			if (!recorded.has(id))
				wrong.push(
					`\`tests\` has no step { "recorded": { "kind": "${id}", "do": "${act}", … } }`,
				);
		for (const id of recorded)
			if (!ids.includes(id))
				wrong.push(`the part does not declare ${act} for ${id}`);
	}
	return steps;
}

const isText = (value: unknown): value is string =>
	typeof value === "string" &&
	value.trim() !== "" &&
	value.isWellFormed() &&
	value.length <= TESTS.text;
const only = (raw: Raw, ...keys: string[]) =>
	Object.keys(raw).length === keys.length &&
	keys.every((key) => Object.hasOwn(raw, key));
function targetOf(raw: unknown): Target | undefined {
	if (!isObject(raw) || !only(raw, "role", "name")) return undefined;
	const { role, name } = raw;
	return isText(role) && isText(name) ? { role, name } : undefined;
}

/** One step of a test, or what is wrong with it. */
function stepOf(raw: unknown, kinds: readonly Kind[]): CheckStep | string {
	if (!isObject(raw)) return "a step is an object";
	const target = 'an object { "role": text, "name": text }';
	if (only(raw, "press"))
		return targetOf(raw.press)
			? { press: targetOf(raw.press) as Target }
			: `\`press\` is ${target}`;
	if (only(raw, "type", "into")) {
		const into = targetOf(raw.into);
		if (!into) return `\`into\` is ${target}`;
		return isText(raw.type) ? { type: raw.type, into } : "`type` is text";
	}
	if (only(raw, "key")) {
		const key = STEP_KEYS.find((one) => one === raw.key);
		return key ? { key } : `\`key\` is one of ${STEP_KEYS.join(", ")}`;
	}
	if (only(raw, "see"))
		return isText(raw.see) ? { see: raw.see } : "`see` is text";
	if (only(raw, "gone"))
		return isText(raw.gone) ? { gone: raw.gone } : "`gone` is text";
	if (!only(raw, "recorded"))
		return "a step is one of press, type with into, key, see, gone, recorded";
	const { recorded } = raw;
	const kind = isObject(recorded)
		? kinds.find(({ id }) => id === recorded.kind)
		: undefined;
	if (
		!isObject(recorded) ||
		!kind ||
		!only(recorded, "do", "kind", "vals") ||
		(recorded.do !== "add" && recorded.do !== "change")
	)
		return "`recorded` is { do, kind, vals } with do set to add or change";
	const vals = isObject(recorded.vals) ? Object.entries(recorded.vals) : [];
	const isKnown = ([id, value]: [string, unknown]) =>
		isLiteral(value) &&
		kind.fields.some((field) => field.id === id && !field.retired);
	if (!vals.length || !vals.every(isKnown))
		return `\`vals\` holds values of the fields of \`${kind.id}\``;
	return {
		recorded: {
			do: recorded.do,
			kind: kind.id,
			vals: Object.fromEntries(vals) as Record<Id, Literal>,
		},
	};
}

type Any = Node & Record<string, unknown>;
const isNode = (value: unknown): value is Any =>
	isObject(value) && typeof value.type === "string";
/** `space.<name>`, however it is written. */
const isOfSpace = (value: unknown, name: string): boolean =>
	isNode(value) &&
	value.type === "MemberExpression" &&
	isNode(value.object) &&
	value.object.name === "space" &&
	nameOf(value) === name;
function nameOf({ computed, property }: Any): string | undefined {
	if (!isNode(property)) return undefined;
	const { name, value } = property;
	if (!computed) return typeof name === "string" ? name : undefined;
	return typeof value === "string" ? value : undefined;
}

/**
 * What the script names beyond what the part declares, as far as it can be read off it. The page
 * refuses it in any case; this tells the model before a browser has to.
 */
function undeclared(js: string, part: PartProps["Custom"]): string[] {
	const wrong = new Set<string>();
	const read = (id: string | undefined, { loc }: Node) => {
		if (id !== undefined && !part.reads.includes(id))
			wrong.add(
				`js line ${loc?.start.line}: \`space.data.${id.slice(0, 64)}\` is not among what the part reads: ${part.reads.join(", ") || "nothing"}`,
			);
	};
	const visit = (node: Any): void => {
		if (node.type === "MemberExpression" && isOfSpace(node.object, "data"))
			read(nameOf(node), node);
		if (
			node.type === "VariableDeclarator" &&
			isOfSpace(node.init, "data") &&
			isNode(node.id) &&
			node.id.type === "ObjectPattern"
		)
			for (const one of node.id.properties as Any[])
				if (isNode(one.key) && !one.computed)
					read((one.key.name ?? one.key.value) as string, one);
		if (node.type === "CallExpression") {
			const [first] = node.arguments as Any[];
			const at = `js line ${node.loc?.start.line}`;
			if (isOfSpace(node.callee, "add")) {
				const kind = first?.type === "Literal" ? first.value : undefined;
				if (!part.adds)
					wrong.add(`${at}: the part does not declare that it adds a record`);
				else if (kind !== undefined && !part.adds.includes(`${kind}`))
					wrong.add(
						`${at}: the part adds only ${part.adds.join(", ")}, not ${JSON.stringify(kind)}`,
					);
			}
			if (isOfSpace(node.callee, "change") && !part.changes)
				wrong.add(`${at}: the part does not declare that it changes a record`);
		}
		for (const value of Object.values(node))
			for (const child of Array.isArray(value) ? value : [value])
				if (isNode(child)) visit(child);
	};
	// It parses: `checkCode` has read it already.
	visit(
		parse(js, {
			ecmaVersion: 2023,
			sourceType: "script",
			allowReturnOutsideFunction: true,
			allowHashBang: false,
			locations: true,
		}) as unknown as Any,
	);
	return [...wrong];
}
