import { numberField } from "./answers.ts";
import { isPart, OPENS } from "./parts.ts";
import type {
	Cond,
	El,
	Id,
	Literal,
	Page,
	SpaceDef,
	VisibleWhen,
	Where,
} from "./types.ts";

type Test = VisibleWhen & { written?: true };

/** The Builder also uses this for the values it draws. */
export function holds(when: Test, value: unknown): boolean {
	if (when.written && value === undefined) return false;
	if ("eq" in when) return value === when.eq;
	if ("ne" in when) return value !== when.ne;
	if (typeof value !== "number") return false;
	if ("gt" in when) return value > when.gt;
	if ("gte" in when) return value >= when.gte;
	if ("lt" in when) return value < when.lt;
	return "lte" in when && value <= when.lte;
}

/** Each place grows independently. A later press need not see the same answers, or still
 * have access to an earlier control. Even mutually exclusive orders of presses count. */
interface Values {
	fixed: Set<Literal | undefined>;
	text?: true;
	ranges?: { min: number; max: number; whole?: true }[];
}
const start = (): Values => ({ fixed: new Set([undefined]) });
const numeric = (min = -Number.MAX_VALUE, max = Number.MAX_VALUE) => ({
	min,
	max,
});

function addControl(at: (path: string) => Values, el: El): string | undefined {
	const offer = (path: string, choices: Literal[]) => {
		const { fixed } = at(path);
		const before = fixed.size;
		for (const choice of choices) fixed.add(choice);
		return fixed.size > before ? path : undefined;
	};
	const press = el.on?.press;
	if (press?.do === "set") return offer(press.at, [press.to]);
	if (isPart("Toggle")(el)) return offer(el.props.at, [true, false]);
	if (isPart("Choice")(el)) return offer(el.props.at, el.props.choices);
	if (isPart("TextField")(el)) {
		const values = at(el.props.at);
		if (values.text) return;
		values.text = true;
		return el.props.at;
	}
	if (isPart("NumberField")(el)) {
		const { at: path, min, max } = el.props;
		const values = at(path);
		values.ranges ??= [];
		values.ranges.push(numeric(min, max));
		return path;
	}
}

function answers(def: SpaceDef, path: string): Values {
	const none: Values = { fixed: new Set() };
	if (path === "/me/owner") return { fixed: new Set([false]) };
	const [, root, id = "", key, field] = path.split("/");
	const query = def.queries[id];
	if (root !== "data" || !query) return none;
	const kind = def.kinds.find((k) => k.id === query.from);
	const part = key === "row" ? field : key;
	if (part === "text" || part === "when") return { ...none, text: true };
	if (part === "value") {
		const measure = query.daily ?? query.pick;
		if (measure === "count")
			return { ...none, ranges: [{ ...numeric(0), whole: true }] };
		const f = kind && numberField(query, kind);
		if (kind && !f) return start();
		// A sum, unlike a single reading or an average, can exceed the field's limits.
		const range = measure === "sum" ? numeric() : numeric(f?.min, f?.max);
		return { ...start(), ranges: [range] };
	}
	const f = kind?.fields.find((f) => f.id === field);
	if (!f) return none;
	// A value absent from an old record stays absent, including an unticked check.
	const values = start();
	if (f.type === "number") values.ranges = [numeric(f.min, f.max)];
	if (f.type === "text") values.text = true;
	if (f.type === "choice")
		for (const value of f.choices ?? []) values.fixed.add(value);
	if (f.type === "check") values.fixed.add(true).add(false);
	return values;
}

/** Smallest representable number strictly above x. In particular, two adjacent bounds
 * can leave no number between them. */
function above(x: number): number {
	if (x === 0) return Number.MIN_VALUE;
	const n = new Float64Array([x]);
	const bits = new BigUint64Array(n.buffer);
	bits[0] = (bits[0] ?? 0n) + (x > 0 ? 1n : -1n);
	return n[0] as number;
}

/** Test all comparisons on one place together. Equalities supply the only candidate;
 * otherwise try the lower bound, advancing past each excluded point at most once. */
function possible(
	values: Values,
	needs: readonly Test[],
	active?: Where,
): boolean {
	const fits = (x: Literal | undefined) =>
		(!active || filters(active, x)) && needs.every((w) => holds(w, x));
	const eq = needs.find((w) => "eq" in w);
	if (eq) {
		const x = eq.eq;
		if (!fits(x)) return false;
		if (values.fixed.has(x)) return true;
		if (typeof x === "string") return !!values.text && x !== "";
		return (
			typeof x === "number" &&
			!!values.ranges?.some(
				({ min, max, whole }) =>
					x >= min && x <= max && (!whole || Number.isInteger(x)),
			)
		);
	}
	for (const x of values.fixed) if (fits(x)) return true;
	if (values.text) {
		// There are always more words than the finite exclusions.
		return needs.every((w) => "ne" in w);
	}
	for (const { min, max, whole } of values.ranges ?? []) {
		let x = min;
		for (const w of needs) {
			if ("gte" in w) x = Math.max(x, w.gte);
			if ("gt" in w) x = Math.max(x, above(w.gt));
		}
		if (whole) x = Math.ceil(x);
		while (x <= max && needs.some((w) => "ne" in w && w.ne === x))
			x = whole ? Math.ceil(above(x)) : above(x);
		if (x <= max && fits(x)) return true;
	}
	return false;
}
const filters = ({ any }: Where, value: Literal | undefined) =>
	value !== undefined &&
	value !== any &&
	!(typeof value === "string" && value.normalize("NFKC").trim() === "");

export const keyOf = (page: Id, id: Id) => `${page}/${id}`;
type Needs = Map<string, Test[]>;
/** SQL compares an absent check as false. The renderer instead sees an absent
 * property; only a test against true gives the same answer in both places. */
function standing(query: Id, { f, op, v }: Cond): Test {
	const $state = `/data/${query}/row/${f}` as const;
	if (typeof v === "boolean")
		return (op === "eq") === v ? { $state, eq: true } : { $state, ne: true };
	if (op === "ne") return { $state, ne: v, written: true };
	if (op === "eq") return { $state, eq: v };
	if (typeof v !== "number") throw new Error("expected a numeric comparison");
	switch (op) {
		case "gt":
			return { $state, gt: v };
		case "gte":
			return { $state, gte: v };
		case "lt":
			return { $state, lt: v };
		case "lte":
			return { $state, lte: v };
	}
}
interface Part {
	key: string;
	el: El;
	needs: Needs;
	repeat?: El["repeat"];
}
function parts(def: SpaceDef, { id: page, els, main, side }: Page): Part[] {
	const out: Part[] = [];
	function visit(ids: Id[], above: Test[], repeat?: El["repeat"]) {
		for (const id of ids) {
			const el = els[id];
			if (!el) continue;
			if (el.type === "Button" && (!el.on?.press || !OPENS.has(el.on.press.do)))
				continue;
			const all = el.visible ? [...above, el.visible] : above;
			out.push({
				key: keyOf(page, id),
				el,
				needs: Map.groupBy(all, (w) => w.$state),
				repeat,
			});
			if (!el.children) continue;
			if (!el.repeat) {
				visit(el.children, all, repeat);
				continue;
			}
			const { query } = el.repeat;
			// The original query runs on the server. Its mandatory comparisons can
			// also rule out children, without naming those filters in the shared page.
			const { all: every = [], any, daily } = def.queries[query] ?? {};
			// A condition on entries says nothing about the day's combined value.
			const required = daily
				? []
				: any?.length === 1
					? [...every, ...any]
					: every;
			visit(
				el.children,
				[...all, ...required.map((c) => standing(query, c))],
				el.repeat,
			);
		}
	}
	visit([...main, ...side], []);
	return out;
}

/** A filter that can stand unset places no restriction on a repeated child. Otherwise
 * a row must satisfy both the filter and the conditions on that child. */
function rowFits(
	{ repeat, needs }: Part,
	values: (path: string) => Values,
): boolean {
	if (!repeat?.where) return true;
	const required = new Map<string, Test[]>();
	for (const w of repeat.where) {
		const place = values(w.at),
			tests = needs.get(w.at) ?? [];
		const path = `/data/${repeat.query}/row/${w.f}` as const;
		const row = values(path);
		if (!tests.length) continue;
		const equal = tests.find((t) => "eq" in t);
		// possible() already checked this value, including one she can type.
		const candidates = equal
			? new Set<Literal | undefined>([equal.eq])
			: new Set(
					[...place.fixed].filter((v) => tests.every((t) => holds(t, v))),
				);
		if ([...candidates].some((v) => !filters(w, v))) continue;
		const checks = required.get(path) ?? needs.get(path) ?? [];
		if (!equal && place.ranges) {
			// For equality the same number must fit both places. For an order
			// comparison only the least restrictive reachable threshold matters.
			if (w.op === "eq") {
				const ranges = place.ranges.flatMap((a) =>
					(row.ranges ?? []).map((b) =>
						numeric(Math.max(a.min, b.min), Math.min(a.max, b.max)),
					),
				);
				if (possible({ fixed: new Set(), ranges }, [...tests, ...checks]))
					continue;
			} else {
				const least = w.op === "gte";
				for (const { min, max } of place.ranges) {
					let x = least ? min : max;
					for (const t of tests) {
						if (least && "gt" in t) x = Math.max(x, above(t.gt));
						if (least && "gte" in t) x = Math.max(x, t.gte);
						if (!least && "lt" in t) x = Math.min(x, -above(-t.lt));
						if (!least && "lte" in t) x = Math.min(x, t.lte);
					}
					while (
						x >= min &&
						x <= max &&
						tests.some((t) => "ne" in t && t.ne === x)
					)
						x = least ? above(x) : -above(-x);
					if (x >= min && x <= max && tests.every((t) => holds(t, x)))
						candidates.add(x);
				}
			}
		}
		const fits = [...candidates].flatMap((v) => {
			if (v === undefined) return [];
			if (w.op === "has") {
				const exact = checks.find((t) => "eq" in t);
				const plain = (x: Literal) =>
					String(x).normalize("NFKC").trim().toLowerCase();
				return !exact || plain(exact.eq).includes(plain(v)) ? [checks] : [];
			}
			const test = { $state: path, [w.op]: v } as unknown as VisibleWhen;
			const also = [...checks, test];
			if (possible(row, also)) return [also];
			return v === false && checks.every((t) => holds(t, undefined))
				? [checks]
				: [];
		});
		if (!fits.length) return false;
		if (fits.length === 1 && fits[0]) required.set(path, fits[0]);
	}
	return true;
}

/** Reachability and the live filters of every reachable part. Each part contributes its
 * controls once. No combinations of states are stored or enumerated. */
export function reachOf(def: SpaceDef): ReadonlyMap<string, Where[]> {
	const ui = new Map<string, Values>();
	const values = (path: string) => {
		let v = ui.get(path);
		if (!v) {
			v = path.startsWith("/ui/") ? start() : answers(def, path);
			ui.set(path, v);
		}
		return v;
	};
	const pending = new Set(def.pages.flatMap((page) => parts(def, page)));
	const waiting = new Map<string, Set<Part>>();
	const reached = new Set<Part>();
	const wait = (path: string, part: Part) => {
		if (!path.startsWith("/ui/")) return;
		const blocked = waiting.get(path) ?? new Set<Part>();
		blocked.add(part);
		waiting.set(path, blocked);
	};
	// Set iteration visits new additions, coalescing several changes before a retry.
	next: for (const part of pending) {
		pending.delete(part);
		for (const [path, tests] of part.needs) {
			if (possible(values(path), tests)) continue;
			wait(path, part);
			continue next;
		}
		if (!rowFits(part, values)) {
			for (const w of part.repeat?.where ?? []) wait(w.at, part);
			continue;
		}
		reached.add(part);
		const changed = addControl(values, part.el);
		if (!changed) continue;
		for (const one of waiting.get(changed) ?? [])
			if (!reached.has(one)) pending.add(one);
		waiting.delete(changed);
	}
	return new Map(
		[...reached].map(({ key, el, needs }) => {
			const where =
				el.repeat?.where ?? (el.props.where as Where[] | undefined) ?? [];
			return [
				key,
				where.filter((w) => possible(values(w.at), needs.get(w.at) ?? [], w)),
			];
		}),
	);
}
