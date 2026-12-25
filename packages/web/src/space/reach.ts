import { numberField } from "./answers.ts";
import { isPart, OPENS } from "./parts.ts";
import type {
	El,
	Id,
	Literal,
	Page,
	SpaceDef,
	VisibleWhen,
	Where,
} from "./types.ts";

/** The Builder also uses this for the values it draws. */
export function holds(when: VisibleWhen, value: unknown): boolean {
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

function addControl(at: (path: string) => Values, el: El): void {
	const press = el.on?.press;
	if (press?.do === "set") at(press.at).fixed.add(press.to);
	else if (isPart("Toggle")(el)) at(el.props.at).fixed.add(true).add(false);
	else if (isPart("Choice")(el)) {
		const { fixed } = at(el.props.at);
		for (const choice of el.props.choices) fixed.add(choice);
	} else if (isPart("TextField")(el)) at(el.props.at).text = true;
	else if (isPart("NumberField")(el)) {
		const { at: path, min, max } = el.props;
		const values = at(path);
		values.ranges ??= [];
		values.ranges.push(numeric(min, max));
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
		if (query.pick === "count")
			return { ...none, ranges: [{ ...numeric(0), whole: true }] };
		if (kind && !numberField(query, kind)) return start();
		return { ...start(), ranges: [numeric()] };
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
	needs: readonly VisibleWhen[],
	active?: Where,
): boolean {
	const fits = (x: Literal | undefined) =>
		(!active || filters(active, x)) && needs.every((w) => holds(w, x));
	for (const x of values.fixed) if (fits(x)) return true;
	const eq = needs.find((w) => "eq" in w);
	if (values.text) {
		if (eq) return typeof eq.eq === "string" && eq.eq !== "" && fits(eq.eq);
		// There are always more words than the finite exclusions.
		return needs.every((w) => "ne" in w);
	}
	for (const { min, max, whole } of values.ranges ?? []) {
		let x = min;
		for (const w of needs) {
			if ("eq" in w && typeof w.eq === "number") x = Math.max(x, w.eq);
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
type Needs = Map<string, VisibleWhen[]>;
interface Part {
	key: string;
	el: El;
	needs: Needs;
	repeat?: El["repeat"];
}
function parts(def: SpaceDef, { id: page, els, main, side }: Page): Part[] {
	const out: Part[] = [];
	function visit(ids: Id[], above: VisibleWhen[], repeat?: El["repeat"]) {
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
			const standing = (def.queries[query]?.all ?? []).flatMap(
				({ f, op, v }) => {
					// SQL treats a missing check as false; the renderer sees undefined.
					if (typeof v === "boolean" && (op === "eq" ? !v : v)) return [];
					return [
						{
							$state: `/data/${query}/row/${f}`,
							[op]: v,
						} as unknown as VisibleWhen,
					];
				},
			);
			visit(el.children, [...all, ...standing], el.repeat);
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
	const required = new Map<string, VisibleWhen[]>();
	for (const w of repeat.where) {
		const place = values(w.at),
			tests = needs.get(w.at) ?? [];
		const path = `/data/${repeat.query}/row/${w.f}` as const;
		const row = values(path);
		if (!tests.length) continue;
		const candidates = new Set(
			[...place.fixed].filter((v) => tests.every((t) => holds(t, v))),
		);
		if ([...candidates].some((v) => !filters(w, v))) continue;
		const checks = required.get(path) ?? needs.get(path) ?? [];
		const equal = tests.find((t) => "eq" in t);
		if (equal) candidates.add(equal.eq);
		else if (place.ranges) {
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
	const waiting = new Set(def.pages.flatMap((page) => parts(def, page)));
	const reached: Part[] = [];
	let before: number;
	do {
		before = waiting.size;
		for (const part of waiting) {
			if (
				![...part.needs].every(([path, tests]) =>
					possible(values(path), tests),
				) ||
				!rowFits(part, values)
			)
				continue;
			waiting.delete(part);
			reached.push(part);
			addControl(values, part.el);
		}
	} while (waiting.size < before);
	return new Map(
		reached.map(({ key, el, needs }) => {
			const where =
				el.repeat?.where ?? (el.props.where as Where[] | undefined) ?? [];
			return [
				key,
				where.filter((w) => possible(values(w.at), needs.get(w.at) ?? [], w)),
			];
		}),
	);
}
