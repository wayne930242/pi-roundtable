import type { El, Id, Page, SpaceDef } from "../space/types.ts";

/**
 * Every single change of a definition: each leaf of it with another value, without it, each list
 * in another order, each part elsewhere or gone, and what may stand there and does not. Most of
 * the values fit nowhere; which do is for the check to say.
 */

type Path = (string | number)[];
type Loose = Record<string | number, unknown>;
export interface Change {
	/** Such as `changed pages/0/els/entry/props/title`. */
	name: string;
	/** Changes a copy, in the first of these ways that the check lets through. */
	ways: ((def: SpaceDef) => void)[];
	/** The page it is on, when it is on one. */
	page?: Id;
}

const get = (value: unknown, path: Path) =>
	path.reduce<unknown>((at, key) => (at as Loose | undefined)?.[key], value);
const put = (path: Path, value: unknown) => (def: SpaceDef) => {
	const at = get(def, path.slice(0, -1)) as Loose;
	at[path.at(-1) ?? ""] = structuredClone(value);
};
const drop = (path: Path) => (def: SpaceDef) => {
	const at = get(def, path.slice(0, -1));
	const key = path.at(-1) ?? "";
	if (Array.isArray(at)) at.splice(Number(key), 1);
	else delete (at as Loose)[key];
};
const isHeld = (value: unknown): value is Loose =>
	value !== null && typeof value === "object";
function* walk(value: unknown, path: Path = []): Generator<[Path, unknown]> {
	if (path.length) yield [path, value];
	if (isHeld(value))
		for (const key of Object.keys(value))
			yield* walk(value[key], [
				...path,
				Array.isArray(value) ? Number(key) : key,
			]);
}

const OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "has"];
/** Other values for a text, by what it stands under. */
function texts(def: SpaceDef, path: Path, was: string): string[] {
	const key = [...path].reverse().find((one) => typeof one === "string") ?? "";
	const queries = Object.keys(def.queries);
	const fields = def.kinds.flatMap(({ fields }) => fields.map(({ id }) => id));
	const kinds = def.kinds.map(({ id }) => id);
	const pages = def.pages.map(({ id }) => id);
	const known: Record<string, string[]> = {
		op: OPS,
		f: fields,
		of: fields,
		text: fields,
		check: fields,
		columns: ["when", "kind", "text", ...fields],
		from: [
			...kinds,
			"source:watch.hrv",
			"source:watch.steps",
			"source:counter.pages",
		],
		pick: ["rows", "last", "count", "sum", "avg", "min", "max"],
		order: ["new", "old"],
		as: ["plain", "minutes"],
		form: ["bars", "line", "pair"],
		dir: ["down", "across"],
		tone: ["plain", "good", "warn", "bad"],
		agent: ["health", "librarian"],
		schedule: ["daily-recovery", "weekly"],
		source: ["watch", "counter"],
		refresh: ["watch", "counter"],
		page: pages,
		kinds,
		adds: kinds,
		changes: kinds,
		lead: queries,
		rest: queries,
		query: queries,
		queries,
		reads: queries,
		at: ["/ui/word", "/ui/mood", "/ui/long", "/ui/read", "/ui/least"],
		$state: [
			...queries.flatMap((id) => [`/data/${id}/value`, `/data/${id}/text`]),
			"/data/books/row/title",
			"/data/books/row/pages",
			"/me/owner",
			"/ui/word",
		],
		type: ["Text", "Badge", "Divider", "Stack", "Section", "Toggle"],
		show: fields.map((id) => `{${id}}`),
	};
	const words = [`${was} x`, `x_${was}`];
	const own = known[key]?.filter((one) => one !== was) ?? [];
	if (key === "$template")
		words.push(
			...queries.map((id) =>
				was.replace(/\/data\/\w+\/text/, `/data/${id}/text`),
			),
		);
	// Under `v` stands what a field holds.
	if (key === "v" || key === "choices")
		own.push(
			...def.kinds.flatMap((kind) =>
				kind.fields.flatMap((f) => f.choices ?? []),
			),
		);
	return [...own, ...words].filter((one) => one !== was);
}
const others = (def: SpaceDef, path: Path, was: unknown): unknown[] =>
	typeof was === "string"
		? texts(def, path, was)
		: typeof was === "number"
			? [was + 1, was - 1, was * 2, was + 10, was - 10, 2, 3]
			: typeof was === "boolean"
				? [!was]
				: [];

const lists = (page: Page): Id[][] => [
	page.main,
	page.side,
	...Object.values(page.els).flatMap((el) =>
		el.children ? [el.children] : [],
	),
];
/** Takes an element off its page, with what is in it. */
function takeOff(page: Page, id: Id): void {
	for (const child of [...(page.els[id]?.children ?? [])]) takeOff(page, child);
	for (const list of lists(page))
		if (list.includes(id)) list.splice(list.indexOf(id), 1);
	delete page.els[id];
}

function* onPage(def: SpaceDef, index: number): Generator<Change> {
	const page = def.pages[index] as Page;
	const on = (change: (page: Page) => void) => (def: SpaceDef) =>
		change(def.pages[index] as Page);
	const count = Object.keys(def.queries).find(
		(id) => def.queries[id]?.pick === "count",
	);
	const rows = Object.keys(def.queries).find(
		(id) => def.queries[id]?.limit !== undefined,
	);
	for (const [id, el] of Object.entries(page.els)) {
		const where = `pages/${index}/els/${id}`;
		const change = (name: string, ...ways: Change["ways"]): Change => ({
			name: `${name} ${where}`,
			page: page.id,
			ways,
		});
		yield change(
			"gone",
			on((page) => takeOff(page, id)),
		);
		// Elsewhere: first or last in each other list, and another id for the same part.
		for (const [at, list] of lists(page).entries())
			if (!list.includes(id))
				yield change(
					`moved to ${at}`,
					on((page) => {
						const all = lists(page);
						for (const one of all)
							if (one.includes(id)) one.splice(one.indexOf(id), 1);
						all[at]?.push(id);
					}),
				);
		yield change(
			"another id",
			on((page) => {
				page.els[`${id}_2`] = page.els[id] as El;
				delete page.els[id];
				for (const list of lists(page))
					if (list.includes(id)) list[list.indexOf(id)] = `${id}_2`;
			}),
		);
		const add = (key: string, value: unknown) =>
			change(`added ${key}`, put(["pages", index, "els", id, key], value));
		if (!el.visible) {
			yield add("visible", { $state: `/data/${count}/value`, gt: 0 });
			yield add("visible", { $state: "/me/owner", eq: true });
		}
		if (!el.repeat && el.children && rows) yield add("repeat", { query: rows });
		const props: Record<string, unknown[]> = {
			title: ["Titled"],
			tone: ["bad"],
			hint: ["Hinted"],
			unit: ["cups"],
			goal: [100, 400],
			limit: [[100], [100, 80]],
			ranges: [
				[7, 60],
				[14, 60],
				[30, 60],
				[31, 60],
			],
			refresh: ["watch", "counter"],
			add: [true],
			open: [true],
			dir: ["across"],
			max: [50],
			min: [2],
			step: [2],
			label: ["Labelled"],
		};
		for (const [key, values] of Object.entries(props))
			if (!Object.hasOwn(el.props, key))
				yield change(
					`added ${key}`,
					...values.map((value) =>
						put(["pages", index, "els", id, "props", key], value),
					),
				);
	}
	yield {
		name: `new pages/${index}`,
		page: page.id,
		ways: [
			on((page) => {
				page.side.push("newest_part");
				page.els.newest_part = { type: "Divider", props: {} };
			}),
		],
	};
}

export function* singleChanges(def: SpaceDef): Generator<Change> {
	for (const [path, was] of walk(def)) {
		const [top, index] = path;
		// The version is the host's own word, and no answer has it.
		if (top === "v") continue;
		const on = top === "pages" ? def.pages[Number(index)]?.id : undefined;
		const change = (name: string, ways: Change["ways"]): Change => ({
			name: `${name} ${path.join("/")}`,
			...(on && { page: on }),
			ways,
		});
		if (!isHeld(was))
			yield change(
				"changed",
				others(def, path, was).map((value) => put(path, value)),
			);
		if (path.length > 1) yield change("without", [drop(path)]);
		if (Array.isArray(was))
			for (let at = 1; at < was.length; at++)
				yield change(`${at} before ${at - 1} in`, [
					(def) => {
						const list = get(def, path) as unknown[];
						list.splice(at - 1, 0, ...list.splice(at, 1));
					},
				]);
	}
	for (const index of def.pages.keys()) yield* onPage(def, index);
	const adds: [string, Path, unknown[]][] = [
		...Object.entries(def.queries).flatMap(
			([id, query]): [string, Path, unknown[]][] =>
				(
					[
						["days", [3, 14]],
						["limit", [2]],
						["order", ["old"]],
						["name", ["Named"]],
						["of", ["dia", "minutes"]],
						[
							"onDays",
							[
								{
									from: "source:watch.steps",
									all: [{ f: "value", op: "gt", v: 1 }],
								},
							],
						],
						[
							"all",
							def.kinds.flatMap(({ fields }) =>
								fields.map(({ id }) => [{ f: id, op: "ne", v: 77 }]),
							),
						],
					] as [string, unknown[]][]
				).flatMap(([key, values]) =>
					Object.hasOwn(query, key)
						? []
						: [[key, ["queries", id, key], values]],
				),
		),
		...def.kinds.flatMap((kind, at): [string, Path, unknown[]][] => [
			["retired", ["kinds", at, "retired"], [true]],
			[
				"flag",
				["kinds", at, "flag"],
				kind.fields.map(({ id }) => ({
					label: "F",
					any: [{ f: id, op: "ne", v: 70 }],
				})),
			],
			...kind.fields.flatMap((_, n): [string, Path, unknown[]][] =>
				(
					[
						["retired", [true]],
						["optional", [true]],
						["unit", ["cups"]],
						["step", [0.5]],
					] as [string, unknown[]][]
				).map(([key, values]) => [
					key,
					["kinds", at, "fields", n, key],
					values,
				]),
			),
			[
				"field",
				["kinds", at, "fields", kind.fields.length],
				[{ id: "extra", name: "Extra", type: "text", optional: true }],
			],
		]),
		[
			"kind",
			["kinds", def.kinds.length],
			[
				{
					id: "extra",
					name: "Extra",
					show: "{how}",
					fields: [{ id: "how", name: "How", type: "text" }],
				},
			],
		],
		[
			"page",
			["pages", def.pages.length],
			[
				{
					id: "extra",
					name: "Extra",
					main: ["extra_words"],
					side: [],
					els: { extra_words: { type: "Text", props: { text: "Extra" } } },
				},
			],
		],
	];
	for (const [name, path, values] of adds)
		if (get(def, path) === undefined)
			yield {
				name: `added ${name} ${path.join("/")}`,
				ways: values.map((value) => put(path, value)),
			};
}
