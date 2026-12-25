import { PARTS, PRESSES } from "../catalog.ts";
import { LIMITS } from "../limits.ts";
import type {
	El,
	Id,
	Literal,
	Page,
	PartType,
	Press,
	SpaceDef,
	VisibleWhen,
} from "../types.ts";
import { checkPart, targetsOf } from "./parts.ts";
import { type PathType, typeOfLiteral } from "./paths.ts";
import { readProps, type World } from "./props.ts";
import { own, type Raw, type Reader, step } from "./reader.ts";
import { type Els, type Placed, placeAll } from "./tree.ts";
import { readWhere } from "./where.ts";

const COMPARE = ["eq", "ne", "gt", "gte", "lt", "lte"] as const;
/** Parts other sets have, which would carry an address. */
const WITH_ADDRESS = new Set([
	"Image",
	"Link",
	"Avatar",
	"Video",
	"Audio",
	"Iframe",
]);

function readVisible(
	w: World,
	value: unknown,
	path: string,
	repeat: Id | undefined,
): VisibleWhen | undefined {
	const { r } = w;
	const raw = r.object(value, path);
	if (!raw) return;
	r.only(raw, path, ["$state", ...COMPARE]);
	const ops = COMPARE.filter((op) => Object.hasOwn(raw, op));
	const [op] = ops;
	if (!op || ops.length > 1)
		return r.add(
			"bad_condition",
			path,
			`exactly one comparison of: ${COMPARE.join(", ")}`,
		);
	const at = step(path, op);
	const other = raw[op];
	if (typeof other === "string") {
		if (r.text(other, at, LIMITS.text) === undefined) return;
	} else if (typeof other !== "boolean" && r.number(other, at) === undefined)
		return;
	const type = typeOfLiteral(other as Literal);
	if (op !== "eq" && op !== "ne" && type !== "number")
		return r.add("bad_condition", at, `\`${op}\` compares numbers`);
	const compare = (held: PathType) => {
		if (held !== type)
			r.add(
				"bad_condition",
				at,
				`${raw.$state} holds a ${held}, not a ${type}`,
			);
	};
	const from = r.need(raw, path, "$state", (from, path) => {
		if (from === "/me/owner") {
			compare("check");
			return from;
		}
		return w.paths.read(from, path, repeat, compare) ? from : undefined;
	});
	return from ? ({ $state: from, [op]: other } as VisibleWhen) : undefined;
}

function readPress(
	w: World,
	value: unknown,
	path: string,
	repeat: Id | undefined,
): Press | undefined {
	const { r } = w;
	const raw = r.object(value, path);
	if (!raw) return;
	return r.need(raw, path, "do", (kind, at) => {
		const press =
			typeof kind === "string"
				? own<{ props: object }>(PRESSES, kind)
				: undefined;
		if (!press)
			return r.add(
				"unknown_press",
				at,
				`must be one of: ${Object.keys(PRESSES).join(", ")}`,
			);
		return {
			do: kind,
			...readProps(w, press.props as Record<string, never>, raw, path, {
				repeat,
				also: ["do"],
			}),
		} as Press;
	});
}

function readElement(
	w: World,
	raw: Raw,
	path: string,
	placed: Placed,
): El | undefined {
	const { r } = w;
	const { repeat } = placed;
	r.only(raw, path, ["type", "props", "children", "visible", "repeat", "on"]);
	const visible = r.may(raw, path, "visible", (v, path) =>
		readVisible(w, v, path, repeat),
	);
	const type = r.need(raw, path, "type", (v, path) => {
		if (typeof v === "string" && Object.hasOwn(PARTS, v)) return v as PartType;
		if (WITH_ADDRESS.has(v as string))
			return r.add(
				"address",
				path,
				"a Space holds no address, picture or link",
			);
		return r.add(
			"unknown_part",
			path,
			`must be one of: ${Object.keys(PARTS).join(", ")}`,
		);
	});
	if (!type) return;
	const part = PARTS[type];
	const { children } = placed;
	if (part.holds && children.length === 0)
		r.add("too_few", step(path, "children"), `${type} needs a child`);
	if (!part.holds && Object.hasOwn(raw, "children"))
		r.add("no_children", step(path, "children"), `${type} holds no others`);
	const inner = r.may(raw, path, "repeat", (v, path) => readRepeat(w, v, path));
	if (Object.hasOwn(raw, "repeat") && !(part.holds && part.repeats))
		r.add("bad_repeat", step(path, "repeat"), `${type} cannot repeat`);
	if (repeat && !part.repeats)
		r.add(
			"bad_repeat",
			step(path, "type"),
			`${type} cannot stand in an element that repeats`,
		);
	const press = readOn(w, raw, path, type, repeat);
	const el = r.need(raw, path, "props", (v, path): El | undefined => {
		const props = r.object(v, path);
		if (!props) return;
		const targets = targetsOf(w, props);
		const el: El = {
			type,
			props: readProps(w, part.props, props, path, { repeat, targets }),
		};
		if (part.holds) el.children = children;
		checkPart(w, el, path, targets);
		return el;
	});
	if (!el) return;
	return {
		...el,
		...(visible && { visible }),
		...(inner && { repeat: inner }),
		...(press && { on: { press } }),
	};
}

function readRepeat(w: World, value: unknown, path: string): El["repeat"] {
	const { r } = w;
	const raw = r.object(value, path);
	if (!raw) return;
	r.only(raw, path, ["query", "where"]);
	const query = r.need(raw, path, "query", (id, path) => {
		const known = w.queries.get(id as Id);
		if (!w.queries.has(id as Id))
			return r.add("unknown_query", path, "there is no such query");
		if (!known) return;
		if (known.query.pick !== "rows")
			return r.add("wrong_query", path, 'needs a query with `pick: "rows"`');
		if ((known.query.limit ?? LIMITS.rows) > LIMITS.repeat)
			return r.add(
				"bad_repeat",
				path,
				`the query needs a \`limit\` of at most ${LIMITS.repeat}`,
			);
		return id as Id;
	});
	const where = r.may(raw, path, "where", (v, path) =>
		readWhere(w, v, path, targetsOf(w, raw)),
	);
	return query === undefined ? undefined : { query, ...(where && { where }) };
}

function readOn(
	w: World,
	raw: Raw,
	path: string,
	type: PartType,
	repeat: Id | undefined,
): Press | undefined {
	const { r } = w;
	const at = step(path, "on");
	if (!PARTS[type].presses) {
		if (Object.hasOwn(raw, "on"))
			r.add("no_press", at, `${type} has no press; use a Button`);
		return;
	}
	return r.need(raw, path, "on", (v, path) => {
		const on = r.object(v, path);
		if (!on) return;
		r.only(on, path, ["press"]);
		return r.need(on, path, "press", (v, path) =>
			readPress(w, v, path, repeat),
		);
	});
}

/** A custom part goes through where it can be tested, or where it is already live as it stands. */
function checkCustom(
	w: World,
	found: { el: El; id: Id; path: string }[],
	pages: readonly Page[],
	previous: SpaceDef | undefined,
): void {
	const { r } = w;
	const fourth = found[LIMITS.custom.parts];
	if (fourth)
		r.add(
			"too_many",
			fourth.path,
			`at most ${LIMITS.custom.parts} Custom parts`,
		);
	const live = new Map(
		(previous?.pages ?? []).flatMap((page) => Object.entries(page.els)),
	);
	const changed = found.filter(
		({ el, id }) => sorted(live.get(id)?.props) !== sorted(el.props),
	);
	const open = new Set(pages.flatMap((page) => [...inSight(page)]));
	for (const { id, path } of changed)
		if (!w.options.runner)
			r.add(
				"custom_off",
				path,
				"this host cannot test Custom parts, so none is added or changed; use other parts",
			);
		else if (!open.has(id))
			r.add(
				"not_placed",
				path,
				"a Custom part stands where it is seen as soon as the page opens: not in a Dialog, a closed Fold or a later tab, and without `visible` on it or around it",
			);
}
/** The elements that are there for everybody, always, and without a press. */
function inSight({ main, side, els }: Page): Set<Id> {
	const open = new Set<Id>();
	const walk = (ids: readonly Id[]): void => {
		for (const id of ids) {
			const el = els[id];
			// One that is met twice is a fault of its own, and may lead round in a circle.
			if (!el || el.visible || open.has(id)) continue;
			open.add(id);
			const { type, props, children = [] } = el;
			if (type === "Dialog" || (type === "Fold" && !props.open)) continue;
			walk(type === "Tabs" ? children.slice(0, 1) : children);
		}
	};
	walk([...main, ...side]);
	return open;
}
/** JSON with its keys in order: a stored definition comes back with them in another one. */
const sorted = (value: unknown): string | undefined =>
	JSON.stringify(value, (_, one: unknown) =>
		one !== null && typeof one === "object" && !Array.isArray(one)
			? Object.fromEntries(
					Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)),
				)
			: one,
	);

/** The page ids as written, before any page is read: a press may name a later one. */
export function pageIds(raw: Raw): ReadonlySet<unknown> {
	const pages: unknown[] = Array.isArray(raw.pages) ? raw.pages : [];
	return new Set(
		pages.flatMap((page) =>
			page !== null && typeof page === "object" && Object.hasOwn(page, "id")
				? (page as Raw).id
				: [],
		),
	);
}

export function readPages(
	w: World,
	raw: Raw,
	previous: SpaceDef | undefined,
): Page[] {
	const { r } = w;
	const custom: { el: El; id: Id; path: string }[] = [];
	/** Where each element id was first used, over all pages. */
	const used = new Map<string, string>();
	const pages = r.need(raw, "", "pages", (v, path) =>
		r.list(
			v,
			path,
			{ min: 1, max: LIMITS.pages },
			(v, path) => {
				const raw = r.object(v, path);
				if (!raw) return;
				r.only(raw, path, ["id", "name", "main", "side", "els"]);
				const id = r.need(raw, path, "id", (v, path) => r.id(v, path));
				const name = r.need(raw, path, "name", (v, path) =>
					r.text(v, path, LIMITS.name),
				);
				const els = readEls(r, raw, path, used);
				const { main, side, placed } = placeAll(r, raw, path, els);
				const page: Page = {
					id: id ?? "",
					name: name ?? "",
					main,
					side,
					els: {},
				};
				if (!els) w.paths.incomplete = true;
				for (const [id, found] of els ?? []) {
					const at = placed.get(id);
					const el = found && at && readElement(w, found.raw, found.path, at);
					if (!el) {
						w.paths.incomplete = true;
						continue;
					}
					page.els[id] = el;
					if (el.type === "Custom") custom.push({ el, id, path: found.path });
				}
				return id === undefined ? undefined : page;
			},
			(page) => page.id,
		),
	);
	checkCustom(w, custom, pages ?? [], previous);
	return pages ?? [];
}

function readEls(
	r: Reader,
	raw: Raw,
	path: string,
	used: Map<string, string>,
): Els | undefined {
	const els = new Map<string, { raw: Raw; path: string } | undefined>();
	return r.need(raw, path, "els", (v, path) => {
		const all = r.object(v, path);
		if (!all) return;
		const entries = Object.entries(all);
		if (entries.length > LIMITS.elements)
			return r.add(
				"too_many",
				path,
				`at most ${LIMITS.elements} elements on a page`,
			);
		for (const [key, value] of entries) {
			const at = step(path, key);
			const id = r.id(key, at);
			const raw = r.object(value, at);
			els.set(key, id && raw ? { raw, path: at } : undefined);
			if (!id || !raw) continue;
			const first = used.get(id);
			if (first)
				r.add(
					"duplicate",
					at,
					`${first} has this id; an element's id is its own in the whole Space`,
				);
			else used.set(id, at);
		}
		return els;
	});
}
