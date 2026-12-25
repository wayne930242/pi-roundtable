import { CLOTHS, type Cloth } from "../api-types.ts";
import { LIMITS } from "../limits.ts";
import type { Id, SpaceDef } from "../types.ts";
import { same } from "./fitness.ts";
import { fits } from "./widths.ts";

/** How long the words of an answer may be. The instructions read these numbers from here. */
export const REPLY = {
	say: 600,
	will: 300,
	did: 80,
	/** Remarks beside a drawing, and the Chinese characters that fit in a line of one. */
	notes: 6,
	line: 8,
	cloths: CLOTHS,
} as const;

/** A remark beside one part of the drawing. */
export interface Note {
	el: Id;
	lines: string[];
}
/** What a plan makes of a Space. Its definition has not been checked yet. */
export interface Plan {
	will: string;
	did: string;
	name?: string;
	cloth?: Cloth;
	def: Raw;
	show: Id;
	notes: Note[];
	/** The names of the pages that are live and would be gone. */
	drops: string[];
}
export type Read =
	| { is: "say"; say: string }
	| { is: "plan"; plan: Plan }
	/** Not the shape of an answer: each sentence says what is wrong with it. */
	| { is: "wrong"; wrong: string[] };

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const KEYS = [
	"will",
	"did",
	"name",
	"cloth",
	"kinds",
	"queries",
	"pages",
	"drop",
	"show",
	"notes",
];

/** The one JSON object of an answer, bare or in a fence; undefined for anything else. */
export function objectOf(answer: string): Raw | undefined {
	const text = answer.trim();
	const fenced = /^```(?:json)?[^\S\n]*\n([\s\S]*)\n```$/.exec(text);
	try {
		const value: unknown = JSON.parse(fenced?.[1] ?? text);
		return isObject(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Reads a model's answer as data, onto the live definition it starts from. It decides about the
 * shape of the answer and which page goes where; whether the definition is a good one is for
 * `checkDef`.
 */
export function readReply(answer: string, base: SpaceDef | undefined): Read {
	const raw = objectOf(answer);
	if (!raw)
		return wrong("the answer is not one JSON object, without words around it");
	const r = new Words();
	if (Object.hasOwn(raw, "say")) {
		const say = r.text(raw, "say", REPLY.say);
		r.only(raw, ["say"], "beside `say`");
		return say && !r.wrong.length ? { is: "say", say } : wrong(...r.wrong);
	}
	r.only(raw, KEYS, "in a plan");
	const will = r.text(raw, "will", REPLY.will);
	const did = r.text(raw, "did", REPLY.did);
	const name =
		!base || Object.hasOwn(raw, "name")
			? r.text(raw, "name", LIMITS.name)
			: undefined;
	const cloth = CLOTHS.find((one) => one === raw.cloth);
	if (raw.cloth !== undefined && !cloth)
		r.say(`\`cloth\` is one of ${CLOTHS.join(", ")}`);
	const { pages, drops } = pagesOf(r, raw, base);
	const show = pages.find(({ id }) => id === raw.show);
	if (!show) r.say("`show` is the id of a page that will be there");
	const plan = {
		will: will ?? "",
		did: did ?? "",
		...(name && { name }),
		...(cloth && { cloth }),
		def: {
			v: 1,
			kinds: kindsOf(r, raw, base),
			queries: queriesOf(r, raw, base, pages),
			pages,
		},
		show: String(show?.id),
		notes: notesOf(r, raw, show),
		drops,
	};
	return r.wrong.length ? wrong(...r.wrong) : { is: "plan", plan };
}
const wrong = (...said: string[]): Read => ({ is: "wrong", wrong: said });

class Words {
	readonly wrong: string[] = [];
	say(what: string) {
		this.wrong.push(what);
	}
	only(raw: Raw, known: readonly string[], where: string) {
		for (const key of Object.keys(raw))
			if (!known.includes(key))
				this.say(
					`there is no key ${JSON.stringify(key.slice(0, 64))} ${where}`,
				);
	}
	text(raw: Raw, key: string, max: number): string | undefined {
		const value = raw[key];
		if (typeof value !== "string" || !value.trim())
			this.say(`\`${key}\` is required and is text`);
		else if ([...value].length > max)
			this.say(`\`${key}\` has at most ${max} characters`);
		else if (!value.isWellFormed() || /\p{Cc}/u.test(value))
			this.say(`\`${key}\` is one line of plain text`);
		else return value.trim();
		return undefined;
	}
	/** The list under a key; none when it may be left out and is. */
	list(raw: Raw, key: string, optional = false): unknown[] {
		const value = raw[key];
		if (Array.isArray(value)) return value;
		if (value !== undefined || !optional) this.say(`\`${key}\` is a list`);
		return [];
	}
}

/** The pages as they would be, and the names of those that would go. Each live one is accounted for. */
function pagesOf(
	r: Words,
	raw: Raw,
	base: SpaceDef | undefined,
): { pages: Raw[]; drops: string[] } {
	const live = new Map(base?.pages.map((page) => [page.id, page]));
	const pages = r.list(raw, "pages").flatMap((item, index): Raw[] => {
		if (!isObject(item)) {
			r.say(`\`pages\` ${index} is an object`);
			return [];
		}
		if (!Object.hasOwn(item, "keep")) return [item];
		r.only(item, ["keep"], "beside `keep`");
		const kept = live.get(item.keep as Id);
		if (kept) return [kept as unknown as Raw];
		r.say(`\`pages\` ${index} keeps a page that is not live`);
		return [];
	});
	const there = new Set(pages.map(({ id }) => id));
	const drop = new Set(r.list(raw, "drop", true));
	for (const id of drop)
		if (!live.has(id as Id)) r.say("`drop` names a page that is not live");
	for (const [id] of live)
		if (there.has(id) === drop.has(id))
			r.say(
				there.has(id)
					? `the page \`${id}\` is both in \`pages\` and in \`drop\``
					: `the page \`${id}\` is live: keep it, change it, or name it in \`drop\``,
			);
	return {
		pages,
		drops: [...live.values()].flatMap(({ id, name }) =>
			there.has(id) ? [] : [name],
		),
	};
}

/** The live kinds, with those of the answer in their places and the new ones behind. */
function kindsOf(r: Words, raw: Raw, base: SpaceDef | undefined): unknown[] {
	const given = r.list(raw, "kinds", true);
	const idOf = (kind: unknown) => (isObject(kind) ? kind.id : undefined);
	const kept = (base?.kinds ?? []).map((kind) => {
		const at = given.findIndex((one) => idOf(one) === kind.id);
		return at < 0 ? kind : given.splice(at, 1)[0];
	});
	return [...kept, ...given];
}

/** The live queries and those of the answer; a live one that nothing on a page names any more goes. */
function queriesOf(
	r: Words,
	raw: Raw,
	base: SpaceDef | undefined,
	pages: readonly Raw[],
): Raw {
	const { queries: given = {} } = raw;
	if (!isObject(given)) {
		r.say("`queries` is an object: a query by its id");
		return {};
	}
	const live = base?.queries ?? {};
	const kept = (base?.pages ?? []).filter((page) =>
		pages.includes(page as unknown as Raw),
	);
	// One that is repeated word for word is no other query.
	const other = (id: string) =>
		Object.hasOwn(given, id) &&
		Object.hasOwn(live, id) &&
		!same(given[id], live[id]);
	for (const page of kept)
		for (const id of namesIn(page))
			if (other(id))
				r.say(
					`the query \`${id}\` is used on \`${page.id}\`, which is kept as it is: leave it, and give yours another id`,
				);
	const named = namesIn(pages);
	return Object.fromEntries(
		Object.entries({ ...live, ...given }).filter(
			([id]) => Object.hasOwn(given, id) || named.has(id),
		),
	);
}
/** Every text in a value that could be an id, and every query that a path in it goes through. */
export function namesIn(value: unknown): Set<string> {
	const names = new Set<string>();
	const walk = (value: unknown, depth: number) => {
		if (typeof value === "string") {
			names.add(value);
			for (const [, id] of value.matchAll(/\/data\/([a-z][a-z0-9_]*)\//g))
				if (id) names.add(id);
		} else if (value !== null && typeof value === "object" && depth > 0)
			for (const one of Object.values(value)) walk(one, depth - 1);
	};
	walk(value, LIMITS.jsonDepth);
	return names;
}

/** A remark whose words are too wide for its place is left out: the drawing is right without it. */
function notesOf(r: Words, raw: Raw, show: Raw | undefined): Note[] {
	const els = isObject(show?.els) ? show.els : {};
	return r
		.list(raw, "notes", true)
		.flatMap((item): Note[] => {
			const { el, lines } = isObject(item) ? item : ({} as Raw);
			if (
				typeof el !== "string" ||
				!Array.isArray(lines) ||
				!lines.every((line) => typeof line === "string")
			) {
				r.say('each of `notes` is { "el": id, "lines": [text] }');
				return [];
			}
			const said = lines.map((line: string) => line.trim()).filter(Boolean);
			const good =
				Object.hasOwn(els, el) &&
				said.length > 0 &&
				said.length <= 2 &&
				said.every((line) => fits(line, REPLY.line));
			return good ? [{ el, lines: said }] : [];
		})
		.slice(0, REPLY.notes);
}
