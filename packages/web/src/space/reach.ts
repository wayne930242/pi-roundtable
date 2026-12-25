import { isPart, readersOf } from "./parts.ts";
import type { El, Id, Literal, Page, VisibleWhen } from "./types.ts";

/**
 * Which parts of a page someone can bring up by the controls that stand on it. Found by doing it:
 * from the page as it opens, each thing that can be pressed, turned or typed is tried, until nothing
 * new comes of it.
 */

/** What a place of the state holds; undefined before anybody wrote there. */
type Held = Literal | undefined;

/** Whether a condition holds for what stands at its place. The renderer decides the same way. */
export function holds(when: VisibleWhen, value: unknown): boolean {
	if ("eq" in when) return value === when.eq;
	if ("ne" in when) return value !== when.ne;
	if (typeof value !== "number") return false;
	if ("gt" in when) return value > when.gt;
	if ("gte" in when) return value >= when.gte;
	return "lt" in when ? value < when.lt : value <= when.lte;
}
function literalOf({ $state: _, ...compare }: VisibleWhen): Literal {
	const [value = true] = Object.values(compare) as Literal[];
	return value;
}

/** An element with every condition it stands behind, its own and those of what holds it. */
interface Behind {
	key: string;
	el: Pick<El, "type" | "props" | "on">;
	needs: VisibleWhen[];
}
/** An element's name among those of all pages. */
export const keyOf = (page: Id, el: Id): string => `${page}/${el}`;

function behind({ id: page, main, side, els }: Page): Behind[] {
	const walk = (ids: readonly Id[], above: VisibleWhen[]): Behind[] =>
		ids.flatMap((id) => {
			const el = els[id];
			if (!el) return [];
			const needs = el.visible ? [...above, el.visible] : above;
			return [
				{ key: keyOf(page, id), el, needs },
				...walk(el.children ?? [], needs),
			];
		});
	return walk([...main, ...side], []);
}

/** A control: the place it writes, and what it can make of what stands there. */
interface Control {
	at: string;
	needs: VisibleWhen[];
	next(now: Held): Held[];
}

/** Numbers on every side of these, and they themselves. */
function around(numbers: readonly number[]): number[] {
	const all = [...new Set(numbers)].sort((a, b) => a - b);
	const [first = 0, last = 0] = [all[0], all.at(-1)];
	const between = all.map((one, at) => (one + (all[at + 1] ?? one)) / 2);
	return [first - 1, ...all, ...between, last + 1];
}
/** Words that are none of these. */
const otherThan = (words: readonly string[]): string =>
	"x".repeat(Math.max(0, ...words.map(({ length }) => length)) + 1);
/** One value for each way in which these conditions can come out. */
function telling<T extends Held>(
	values: readonly T[],
	conditions: readonly VisibleWhen[],
): T[] {
	const known = new Map<string, T>();
	for (const value of values) {
		const how = conditions.map((when) => (holds(when, value) ? 1 : 0)).join("");
		if (!known.has(how)) known.set(how, value);
	}
	return [...known.values()];
}

/** `asked`: the conditions on its place, which are all that a value matters for. */
function controlOf(
	pages: readonly Page[],
	{ el, needs }: Behind,
	asked: (at: string) => VisibleWhen[],
): Control | undefined {
	const control = (at: string, next: Control["next"]): Control => ({
		at,
		needs,
		next: (now) => telling(next(now), asked(at)),
	});
	const press = el.on?.press;
	if (press?.do === "set") return control(press.at, () => [press.to]);
	if (isPart("Toggle")(el)) {
		const { at } = el.props;
		// Until it is turned it stands on the side on which it leaves nothing out.
		const all = readersOf(pages, at).some(({ any }) => any === true);
		return control(at, (now) => [!(typeof now === "boolean" ? now : all)]);
	}
	if (isPart("Choice")(el)) {
		const { at, choices } = el.props;
		const all = readersOf(pages, at).find(({ any }) => typeof any === "string");
		// The one that stands there already cannot be chosen again.
		return control(at, (now) =>
			choices.filter((one) => one !== (now ?? all?.any)),
		);
	}
	if (isPart("TextField")(el)) {
		const { at } = el.props;
		const words = asked(at)
			.map(literalOf)
			// A line takes no other words.
			.filter((one) => typeof one === "string" && !/\p{Cc}/u.test(one));
		const typed = [...words, otherThan(words as string[]), undefined];
		return control(at, () => typed);
	}
	if (isPart("NumberField")(el)) {
		const { at, min = -Infinity, max = Infinity } = el.props;
		const bounds = [min, max].filter(Number.isFinite);
		const asks = asked(at)
			.map(literalOf)
			.filter((one) => typeof one === "number");
		const typed = around([...asks, ...bounds]).filter(
			(one) => one >= min && one <= max,
		);
		return control(at, () => [...typed, undefined]);
	}
	return undefined;
}

/**
 * What an answer may hold at one place: one value for each way to meet as many of the conditions
 * on it at once as can be.
 */
function answersFor(conditions: readonly VisibleWhen[]): Literal[] {
	const asked = conditions.map(literalOf);
	const numbers = asked.filter((one) => typeof one === "number");
	const words = asked.filter((one) => typeof one === "string");
	const values: Literal[] = numbers.length
		? around(numbers)
		: words.length
			? [...words, otherThan(words)]
			: [true, false];
	const met = telling(values, conditions).map((value) => ({
		value,
		by: conditions.filter((when) => holds(when, value)),
	}));
	return met
		.filter(
			({ by }) =>
				!met.some(
					(other) =>
						other.by.length > by.length &&
						by.every((when) => other.by.includes(when)),
				),
		)
		.map(({ value }) => value);
}

type State = ReadonlyMap<string, Held>;
/** So many states are looked at in all. What was not brought up by then counts as out of reach. */
const STATES = 10_000;

const isUi = (place: string): boolean => place.startsWith("/ui/");

/**
 * The elements, by `keyOf`, that someone brings up who has these pages and nothing else: some
 * numbers in the answers, which stay as they are, and some presses that lead there from the page
 * as it opens. In doubt an element is not among them.
 */
export function reachOf(pages: readonly Page[]): ReadonlySet<string> {
	const all = pages.flatMap(behind);
	const conditions = new Map<string, VisibleWhen[]>();
	for (const when of new Set(all.flatMap(({ needs }) => needs)))
		conditions.set(when.$state, [...(conditions.get(when.$state) ?? []), when]);
	const asked = (at: string) => conditions.get(at) ?? [];
	const controls = Map.groupBy(
		all.flatMap((one) => controlOf(pages, one, asked) ?? []),
		({ at }) => at,
	);

	/** Every place that has a say in whether these conditions can hold. */
	const placesOf = (needs: readonly VisibleWhen[]): string[] => {
		const places = new Set(needs.map(({ $state }) => $state));
		for (const place of places)
			for (const control of controls.get(place) ?? [])
				for (const { $state } of control.needs) places.add($state);
		return [...places].toSorted();
	};
	const groups = Map.groupBy(all, ({ needs }) =>
		JSON.stringify(placesOf(needs)),
	);

	const reached = new Set<string>();
	let left = STATES;
	const smallest = [...groups]
		.map(([key, waiting]) => ({ places: JSON.parse(key) as string[], waiting }))
		.toSorted((a, b) => a.places.length - b.places.length);
	for (const { places, waiting } of smallest) {
		const open = new Set(waiting);
		const moves = places.flatMap((place) => controls.get(place) ?? []);
		for (const state of statesOf(places, moves, asked)) {
			for (const one of open)
				if (one.needs.every((when) => holds(when, state.get(when.$state)))) {
					reached.add(one.key);
					open.delete(one);
				}
			if (!open.size || --left <= 0) break;
		}
	}
	return reached;
}

/** Every state of these places that the controls lead to, for each set of answers. */
function* statesOf(
	places: readonly string[],
	controls: readonly Control[],
	asked: (at: string) => VisibleWhen[],
): Generator<State> {
	const answers = places.flatMap((place) =>
		isUi(place) ? [] : { place, values: answersFor(asked(place)) },
	);
	for (const start of eachOf(answers)) {
		const known = new Set<string>();
		const next: State[] = [start];
		for (let state = next.shift(); state; state = next.shift()) {
			const key = JSON.stringify(places.map((place) => [state?.get(place)]));
			if (known.has(key)) continue;
			known.add(key);
			yield state;
			for (const { at, needs, next: made } of controls)
				if (needs.every((when) => holds(when, state?.get(when.$state))))
					for (const value of made(state.get(at)))
						next.push(new Map([...state, [at, value]]));
		}
	}
}
function* eachOf(
	[first, ...rest]: readonly { place: string; values: readonly Literal[] }[],
	held: State = new Map(),
): Generator<State> {
	if (!first) return yield held;
	for (const value of first.values)
		yield* eachOf(rest, new Map([...held, [first.place, value]]));
}
