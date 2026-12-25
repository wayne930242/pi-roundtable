import type { SpaceSchedule } from "./api-types.ts";
import { isPart, OPENS, placed } from "./parts.ts";
import { holds, keyOf, reachOf } from "./reach.ts";
import type {
	El,
	Field,
	Id,
	Kind,
	Page,
	Press,
	Query,
	QueryAnswer,
	SpaceDef,
	Where,
} from "./types.ts";

/**
 * What a person a Space is shared with gets of it: the parts his pages draw for him, and of every
 * answer what those parts show. All of it is worked out from the live definition here, on the server.
 */
export interface SharedView {
	def: SpaceDef;
	/** The kinds he may add an entry of. */
	offers: ReadonlySet<Id>;
	/**
	 * By page, the parts its owner alone sees there, without what stands inside another one of them.
	 * That the buttons which act for him are his goes without saying.
	 */
	alone: ReadonlyMap<Id, readonly Id[]>;
	/** An answer with what is drawn of it. */
	tell(query: Id, answer: QueryAnswer): QueryAnswer;
}

/** What the parts draw of the answer of one query. */
interface Drawn {
	/** Its name and how its numbers read. */
	name?: true;
	value?: true;
	text?: true;
	when?: true;
	/** Of its rows, where any of them is drawn. */
	rows?: {
		value?: true;
		/** `missing`: in the place of a field that was never written. */
		text?: true | { missing: Id };
		when?: true;
		flag?: true;
		fields: Set<Id>;
	};
}
type Rows = NonNullable<Drawn["rows"]>;

const known = new WeakMap<SpaceDef, SharedView>();
/** Of a definition that was checked, which stays the same object as long as it is kept. */
export function sharedView(def: SpaceDef): SharedView {
	const before = known.get(def);
	if (before) return before;
	const shown = work(def);
	known.set(def, shown);
	return shown;
}

function work(def: SpaceDef): SharedView {
	const pages = pagesOf(def);
	const { drawn, kinds } = drawnBy(def, pages);
	const offers = new Set(
		pages
			.flatMap(placed)
			.flatMap((el) =>
				isPart("Entry")(el)
					? el.props.kinds
					: isPart("Custom")(el)
						? (el.props.adds ?? [])
						: [],
			),
	);
	return {
		def: {
			v: def.v,
			kinds: def.kinds.flatMap((kind) => kindOf(kind, offers, kinds) ?? []),
			queries: Object.fromEntries(
				Object.entries(def.queries).flatMap(([id, query]) =>
					drawn.has(id) ? [[id, queryOf(query)]] : [],
				),
			),
			pages,
		},
		offers,
		alone: new Map(
			def.pages.map((page, at) => [page.id, aloneOn(page, pages[at])]),
		),
		tell: (query, answer) => told(answer, drawn.get(query) ?? {}),
	};
}

// ── The parts ──

/**
 * The pages, without what no control on them brings up: only a control that is left there counts, so
 * what goes may take another part with it, and it is looked again until nothing does.
 */
function pagesOf(def: SpaceDef): Page[] {
	const out = new Set<string>();
	for (;;) {
		const pages = opened(def, out);
		const reached = reachOf(pages);
		const before = out.size;
		for (const { id: page, els } of pages)
			for (const id of Object.keys(els)) {
				const key = keyOf(page, id);
				if (!reached.has(key)) out.add(key);
			}
		if (out.size === before) return pages;
	}
}

/**
 * The pages without these, and with the buttons that open something he gets. One that opens a part
 * of its owner's alone is left out as that part is; what a button opens may be another button, so it
 * is looked for until no more comes of it.
 */
function opened(def: SpaceDef, out: ReadonlySet<string>): Page[] {
	let read = new Set<string>();
	for (;;) {
		const pages = def.pages.map((page) => pageOf(page, read, out));
		const now = new Set(pages.flatMap(placed).flatMap(uiRead));
		if (now.size === read.size) return pages;
		read = now;
	}
}
function aloneOn({ main, side, els }: Page, left: Page | undefined): Id[] {
	const his = (id: Id): boolean => {
		const { type, on, children = [] } = els[id] as El;
		return type === "Button"
			? !OPENS.has(on?.press?.do as Press["do"])
			: children.length > 0 && children.every(his);
	};
	const walk = (ids: readonly Id[]): Id[] =>
		ids.flatMap((id) => {
			if (left?.els[id]) return walk(els[id]?.children ?? []);
			return his(id) ? [] : id;
		});
	return walk([...main, ...side]);
}
/** The places of the page's own state that an element shows or goes by. */
function uiRead(el: El): string[] {
	const { at, where = [] } = el.props as { at?: string; where?: Where[] };
	return [
		...pathsOf(el),
		...(at === undefined ? [] : [at]),
		...[...where, ...(el.repeat?.where ?? [])].map((one) => one.at),
	].filter((path) => path.startsWith("/ui/"));
}

/** A page without what is not for him; he sees every page, also one that has nothing left. */
function pageOf(
	{ id: page, name, main, side, els }: Page,
	read: ReadonlySet<string>,
	out: ReadonlySet<string>,
): Page {
	const left: Record<Id, El> = {};
	const keep = (ids: readonly Id[]): Id[] =>
		ids.filter((id) => {
			if (!els[id] || out.has(keyOf(page, id))) return false;
			const el = elementOf(els[id], keep, read);
			if (el) left[id] = el;
			return el !== undefined;
		});
	return { id: page, name, main: keep(main), side: keep(side), els: left };
}

function elementOf(
	el: El,
	keep: (ids: readonly Id[]) => Id[],
	read: ReadonlySet<string>,
): El | undefined {
	const { type, children, visible, repeat, on } = el;
	// What stands on the page for its owner alone, and every button that does more than open something.
	if (visible && forOne(el) && !holds(visible, false)) return undefined;
	if (type === "Button") {
		const press = on?.press;
		if (!press || !OPENS.has(press.do)) return undefined;
		if (press.do === "set" && !read.has(press.at)) return undefined;
	}
	const inside = children && keep(children);
	if (children?.length && !inside?.length) return undefined;
	return {
		type,
		props: propsOf(el, inside),
		...(type === "Button" && on && { on }),
		...(inside && { children: inside }),
		...(visible && !forOne(el) && { visible }),
		...(repeat && { repeat }),
	};
}

const forOne = ({ visible }: El): boolean => visible?.$state === "/me/owner";
/** The props without what only an owner's controls need. */
function propsOf(el: El, inside: readonly Id[] | undefined): El["props"] {
	const { type, props, children = [] } = el;
	if (isPart("Tabs")(el))
		return {
			names: el.props.names.filter((_, at) =>
				inside?.includes(children[at] ?? ""),
			),
		};
	const { refresh, add, changes, ...rest } = props;
	if (type === "Numbers" || type === "List" || type === "Custom") return rest;
	return props;
}

// ── What they draw ──

const PATH = /^\/data\/([a-z0-9_]+)\/(?:(value|text|when)|row\/([a-z0-9_]+))$/;
const TEMPLATE = /\$\{([^}]*)\}/g;

/** Every place of the state that an element reads by a path. */
function pathsOf({ props, visible }: El): string[] {
	const bound = Object.values(props).flatMap((value) => {
		if (typeof value !== "object" || value === null) return [];
		const { $state, $template } = value as Record<string, unknown>;
		if (typeof $state === "string") return [$state];
		return typeof $template === "string"
			? [...$template.matchAll(TEMPLATE)].map(([, path = ""]) => path)
			: [];
	});
	return visible ? [...bound, visible.$state] : bound;
}

/** The names of kinds and fields that stand on a page beside their values. */
interface Named {
	kinds: Set<Id>;
	/** As `<kind>/<field>`. */
	fields: Set<string>;
	/** Kinds whose records are written as their `show` says, and those that show their flag. */
	whole: Set<Id>;
	flags: Set<Id>;
	/** Fields whose values are drawn, named or not. */
	values: Set<string>;
}

function drawnBy(def: SpaceDef, pages: readonly Page[]) {
	const drawn = new Map<Id, Drawn>();
	const kinds: Named = {
		kinds: new Set(),
		fields: new Set(),
		whole: new Set(),
		flags: new Set(),
		values: new Set(),
	};
	const kindFrom = (query: Id) =>
		def.kinds.find(({ id }) => id === def.queries[query]?.from);
	/** Marks what is drawn of an answer. */
	const mark = (query: Id, what: Omit<Drawn, "rows">) => {
		const now = drawn.get(query) ?? {};
		drawn.set(query, Object.assign(now, what));
	};
	/** Marks what is drawn of its rows. */
	const rows = (
		query: Id,
		{ fields = [], ...what }: Omit<Rows, "fields"> & { fields?: Id[] },
	) => {
		mark(query, {});
		const now = drawn.get(query) as Drawn;
		now.rows ??= { fields: new Set() };
		const text = now.rows.text === true ? true : (what.text ?? now.rows.text);
		Object.assign(now.rows, what, text && { text });
		const kind = kindFrom(query);
		for (const field of fields) {
			now.rows.fields.add(field);
			if (kind) kinds.values.add(`${kind.id}/${field}`);
		}
		if (kind && what.text) kinds.whole.add(kind.id);
		if (kind && what.flag) kinds.flags.add(kind.id);
	};
	const filter = (query: Id, where: readonly Where[] = []) =>
		rows(query, { fields: where.map(({ f }) => f) });
	const named = (query: Id, fields: readonly Id[]) => {
		const kind = kindFrom(query);
		for (const field of fields)
			if (kind) kinds.fields.add(`${kind.id}/${field}`);
	};

	for (const el of pages.flatMap(placed)) {
		for (const path of pathsOf(el)) {
			const [, query = "", whole, field] = PATH.exec(path) ?? [];
			if (whole) mark(query, { [whole]: true });
			else if (field === "value" || field === "text" || field === "when")
				rows(query, { [field]: true });
			else if (field) rows(query, { fields: [field] });
		}
		if (el.repeat) filter(el.repeat.query, el.repeat.where);
		if (isPart("Numbers")(el))
			for (const query of [el.props.lead, ...el.props.rest])
				mark(query, { name: true, value: true, text: true, when: true });
		else if (isPart("Chart")(el)) {
			const { query, form } = el.props;
			const pair = form === "pair" ? pairOf(kindFrom(query)) : [];
			mark(query, { name: true });
			rows(query, { value: true, text: true, when: true, fields: pair });
			named(query, pair);
		} else if (isPart("Table")(el)) {
			const { queries, columns, where } = el.props;
			const fields = columns.filter((one) => !OWN_COLUMNS.has(one));
			const kind = columns.includes("kind") || columns.includes("text");
			for (const query of queries) {
				filter(query, where);
				rows(query, {
					fields,
					flag: true,
					...(columns.includes("text") && { text: true }),
					// Of several queries the newest row stands first, whichever it came with.
					...((columns.includes("when") || queries.length > 1) && {
						when: true,
					}),
				});
				named(query, fields);
				if (queries.length > 1) mark(query, { name: true });
				const from = kindFrom(query)?.id;
				if (kind && from !== undefined) kinds.kinds.add(from);
			}
		} else if (isPart("List")(el)) {
			const { query, text, check, where } = el.props;
			filter(query, where);
			rows(query, { fields: [text, check], text: { missing: text } });
		} else if (isPart("Custom")(el))
			// Its code gets the answers whole, but for who wrote what.
			for (const query of el.props.reads) {
				const fields = liveIn(kindFrom(query));
				mark(query, { name: true, value: true, text: true, when: true });
				rows(query, {
					value: true,
					text: true,
					when: true,
					flag: true,
					fields,
				});
				named(query, fields);
			}
	}
	return { drawn, kinds };
}

const OWN_COLUMNS: ReadonlySet<string> = new Set(["when", "kind", "text"]);
const liveIn = (kind: Kind | undefined): Id[] =>
	(kind?.fields ?? []).filter(({ retired }) => !retired).map(({ id }) => id);
/** The two numbers of a kind that a chart of pairs draws. */
const pairOf = (kind: Kind | undefined): Id[] =>
	(kind?.fields ?? [])
		.filter(({ type, retired }) => type === "number" && !retired)
		.slice(0, 2)
		.map(({ id }) => id);

// ── What is left of a kind, a query and an answer ──

/** A kind he may add an entry of is there with all its form needs; of another one, what is drawn. */
function kindOf(
	kind: Kind,
	offers: ReadonlySet<Id>,
	named: Named,
): Kind | undefined {
	const { id, name, show, flag, fields, retired } = kind;
	const offered = offers.has(id);
	const whole = named.whole.has(id);
	const left = fields.flatMap((field): Field[] => {
		if (offered && !field.retired) return [field];
		const place = `${id}/${field.id}`;
		const inShow = whole && show.includes(`{${field.id}}`);
		if (!inShow && !named.values.has(place)) return [];
		const { type, unit, as } = field;
		return [
			{
				id: field.id,
				name: named.fields.has(place) ? field.name : "",
				type,
				...(unit !== undefined && { unit }),
				...(as && { as }),
				...(field.retired && { retired: true as const }),
			},
		];
	});
	if (!offered && !whole && !left.length && !named.kinds.has(id))
		return undefined;
	return {
		id,
		name: offered || named.kinds.has(id) ? name : "",
		show: whole ? show : "",
		// What a record is marked for stays on the server, which marks it.
		...(flag &&
			named.flags.has(id) && { flag: { label: flag.label, any: [] } }),
		fields: left,
		...(retired && { retired }),
	};
}

/** What the page has to know of a query; its conditions are not among it. */
const queryOf = ({ from, days, pick }: Query): Query => ({
	from,
	...(days !== undefined && { days }),
	pick,
});

function told(
	{ name, unit, as, value, text, at, when, rows }: QueryAnswer,
	drawn: Drawn,
): QueryAnswer {
	const of = drawn.rows;
	return {
		name: drawn.name ? name : "",
		...(drawn.name && unit !== undefined && { unit }),
		...(drawn.name && as && { as }),
		value: drawn.value ? value : null,
		text: drawn.text ? text : "",
		at: drawn.when ? at : null,
		when: drawn.when ? when : "",
		rows: of ? rows.map((row) => toldRow(row, of)) : [],
	};
}
function toldRow(row: QueryAnswer["rows"][number], of: Rows) {
	const { id, kind, vals, flag } = row;
	const written =
		of.text === true ||
		(of.text !== undefined && !Object.hasOwn(vals, of.text.missing));
	return {
		id,
		kind,
		at: of.when ? row.at : "",
		when: of.when ? row.when : "",
		text: written ? row.text : "",
		value: of.value ? row.value : null,
		vals: Object.fromEntries(
			Object.entries(vals).filter(([field]) => of.fields.has(field)),
		),
		...(of.flag && flag && { flag }),
		// He changes none of them.
		version: null,
	};
}

/**
 * A schedule as he sees it: what it is called, when it runs next, and how the last run ended. Neither
 * which knight runs it nor what the run said is his to see.
 */
export function shownSchedule(found: SpaceSchedule | null) {
	if (!found) return null;
	const { title, nextRun, paused, lastRun, lastStatus } = found;
	const status = lastStatus && plainStatus(lastStatus);
	return {
		title,
		nextRun,
		...(paused && { paused }),
		...(lastRun && { lastRun }),
		...(status && { lastStatus: status }),
	};
}
/** How a run ended, without the words of a check, a knight or an error that the host keeps with it. */
function plainStatus(status: string): string | undefined {
	if (status.startsWith("skipped by precheck")) return "skipped by precheck";
	const woke = "), woke; ";
	const end = status.startsWith("precheck failed (")
		? status.lastIndexOf(woke)
		: -1;
	const rest = (end < 0 ? status : status.slice(end + woke.length)).replace(
		/^woken by precheck; /,
		"",
	);
	if (rest === "ran" || rest === "running") return rest;
	return ["failed: ", "skipped: "].find((start) => rest.startsWith(start));
}
