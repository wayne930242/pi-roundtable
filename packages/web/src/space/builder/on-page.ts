import { answerHead, numberText } from "../answers.ts";
import type { Cloth } from "../api-types.ts";
import { sampleState } from "../sample.ts";
import type { El, Id, Page, Query, SpaceDef, SpaceState } from "../types.ts";
import {
	asBefore,
	differing,
	movedOn,
	readsOf,
	swapsOf,
	without,
} from "./compare.ts";
import { scheduleIn } from "./draw.ts";
import { idsIn } from "./draw-seen.ts";
import { same } from "./fitness.ts";
import { alike, inkOf } from "./look.ts";
import { Names } from "./names.ts";
import { fill, listed, type Say } from "./say.ts";
import { sketch } from "./sketch.ts";
import type { World } from "./world.ts";

export interface Compared {
	def: SpaceDef;
	name: string;
	cloth: Cloth;
	/** The page that is drawn. */
	show: Id;
	/** The Space as it is live; none for a new one. */
	base?: { name: string; cloth: Cloth; def: SpaceDef };
	/** Sample answers to the queries of both definitions: `bothIn`. */
	state: SpaceState;
	world: World;
	say: Say;
}
/** The new definition, with what of the queries only the live one has: parts are drawn both ways. */
export const bothIn = (
	def: SpaceDef,
	base: SpaceDef | undefined,
): SpaceDef => ({
	...def,
	queries: { ...base?.queries, ...def.queries },
});

/** What an element is beside its place, its condition and its press, which have words of their own. */
function restOf({ children: _c, visible: _v, on, ...el }: El): object {
	const { press: _p, ...others } = on ?? {};
	return { ...el, ...(Object.keys(others).length && { on: others }) };
}
/** What a drawing only has samples of, so that it looks otherwise and still does not tell. */
const SAMPLED: Partial<Record<El["type"], RegExp>> = {
	Table: /^props\/columns\b/,
	List: /^props\/(text|check)$/,
};
/** What a query answers, whatever it is called. */
const askedBy = ({ name: _name, ...query }: Query) => query;

type Told = Record<
	| "at"
	| "other"
	| "always"
	| "alone"
	| "others"
	| "shared"
	| "hidden"
	| "moved"
	| "plain",
	Id[]
>;

/** What of one page he cannot see in the drawing. Of a page that is not drawn, that is all of it. */
export class OnPage {
	readonly #drawn: boolean;
	readonly #both: SpaceDef;
	readonly #names: Names;
	#look: string | undefined;
	readonly #inked = new Map<Id, string>();
	/** What holds each element. */
	readonly #holder: ReadonlyMap<Id, Id>;

	constructor(
		private readonly all: Compared,
		private readonly page: Page,
		/** The page as it is live, its parts under the ids that they have now. */
		private readonly live: Page | undefined,
	) {
		this.#drawn = page.id === all.show;
		this.#both = bothIn(all.def, all.base?.def);
		this.#names = this.#namesOn(page, all.state);
		this.#holder = new Map(
			Object.entries(page.els).flatMap(([id, { children = [] }]) =>
				children.map((child): [Id, Id] => [child, id]),
			),
		);
	}

	#namesOn(page: Page, state: SpaceState): Names {
		const { world, say } = this.all;
		return new Names(page, { state, schedule: scheduleIn(world, say) }, say);
	}
	#looks(page: Page, state = this.all.state, inked?: Id): string {
		const { world, say } = this.all;
		return sketch({
			def: this.#both,
			page,
			state,
			schedule: scheduleIn(world, say),
			say,
			...(inked !== undefined && { inked: new Set([inked]) }),
		}).svg;
	}
	/** Whether he sees no other thing of this element where it is inked, with something of it as it was. */
	#sameInk(id: Id, before: { page?: Page; state?: SpaceState }): boolean {
		if (!this.#drawn) return true;
		const { page, all } = this;
		const now = this.#inked.get(id) ?? inkOf(this.#looks(page, all.state, id));
		this.#inked.set(id, now);
		return alike(
			now,
			inkOf(this.#looks(before.page ?? page, before.state ?? all.state, id)),
		);
	}
	#withElement(id: Id, el: El): Page {
		return { ...this.page, els: { ...this.page.els, [id]: el } };
	}

	/**
	 * Everything that differs from the live page and is not to be seen in the drawing, a sentence for
	 * each. `acting`: the parts whose press has been told of.
	 */
	told(acting: ReadonlySet<Id>): string[] {
		const { page, live } = this;
		const { say } = this.all;
		const told: Told = {
			at: [],
			other: [],
			always: [],
			alone: [],
			others: [],
			shared: [],
			hidden: [],
			moved: [],
			plain: [],
		};
		const [forms, marks, days]: string[][] = [[], [], []];
		const reads = new Set<string>();
		for (const id of idsIn(page, [...page.main, ...page.side])) {
			const el = page.els[id];
			if (!el) continue;
			const was =
				live && Object.hasOwn(live.els, id) ? live.els[id] : undefined;
			if (!same(el.visible, was?.visible)) {
				const when = this.#whenOf(id, el, was);
				for (const one of when) told[one].push(id);
				if (!when.length) told.plain.push(id);
			}
			if (!was) {
				const form = this.#drawn ? [] : this.#form(id, el);
				forms?.push(...form);
				// Its press, or what it records, says already that it is there.
				if (!this.#drawn && (form.length || acting.has(id))) continue;
				const place = this.#newOn(id, el);
				if (place) told[place].push(id);
				continue;
			}
			if (el.type !== was.type) {
				const before = {
					...was,
					...(el.children && { children: el.children }),
				};
				if (this.#sameInk(id, { page: this.#withElement(id, before) }))
					told.plain.push(id);
				continue;
			}
			const form = this.#form(id, el, was);
			forms?.push(...form);
			const other = this.#otherReads(id, el, was);
			days?.push(...other.days);
			for (const name of other.names) reads.add(name);
			const rest = this.#unseen(id, el, was, [
				...other.places,
				...(form.length ? ["props/kinds", "props/adds"] : []),
			]);
			marks?.push(...rest.marks);
			if (other.unseen || rest.plain) told.plain.push(id);
		}
		if (live) {
			const { moved, boxed } = movedOn(page, live);
			told.moved = moved;
			told.plain.push(...boxed);
		}
		const names = (ids: Iterable<Id>) => this.#names.of([...new Set(ids)]);
		const each = (words: string, parts: readonly string[]) =>
			Names.each(parts, words, say);
		return [
			...each(say("This goes from the page: {parts}"), this.#gone()),
			...(forms ?? []),
			...each(say("Only there at times: {parts}"), names(told.at)),
			...each(say("There at other times than now: {parts}"), names(told.other)),
			...each(say("Always there from then on: {parts}"), names(told.always)),
			...each(say("Seen by you alone: {parts}"), names(told.alone)),
			...each(
				say("Seen by others and not by you: {parts}"),
				names(told.others),
			),
			...each(
				say("Seen by others too from then on: {parts}"),
				names(told.shared),
			),
			...(marks ?? []),
			...(days ?? []),
			...each(say("Going by other records or numbers than now: {parts}"), [
				...reads,
			]),
			...each(
				say("There too, though the drawing does not show it: {parts}"),
				names(told.hidden),
			),
			...each(say("In another place on the page: {parts}"), names(told.moved)),
			...each(say("Changed as well: {parts}"), names(told.plain)),
		];
	}
	/** What the forms of a new page record. */
	forms(): string[] {
		const { page } = this;
		return idsIn(page, [...page.main, ...page.side]).flatMap((id) => {
			const el = page.els[id];
			return el ? this.#form(id, el) : [];
		});
	}

	#gone(): string[] {
		const { live, page } = this;
		const { base, world } = this.all;
		if (!live || !base) return [];
		const ids = idsIn(live, [...live.main, ...live.side]).filter(
			(id) => !Object.hasOwn(page.els, id),
		);
		if (!ids.length) return [];
		const state = sampleState(base.def, { sources: world.sources });
		return this.#namesOn(live, state).of(ids);
	}

	/** Where to tell of a part that was not there: one that is drawn in ink needs no words. */
	#newOn(id: Id, el: El): "hidden" | "plain" | undefined {
		if (!this.#drawn) return "hidden";
		const { page, live } = this;
		// A box has no ink of its own, and can set out otherwise what stood there before.
		if (live && (el.type === "Stack" || el.type === "Grid"))
			return el.children?.some((id) => Object.hasOwn(live.els, id))
				? "plain"
				: undefined;
		this.#look ??= this.#looks(page);
		return this.#looks(without(page, id)) === this.#look ? "hidden" : undefined;
	}

	/** Which words a new condition has. Whose the Space is never changes, so that is no matter of time. */
	#whenOf(id: Id, el: El, was: El | undefined): (keyof Told)[] {
		const [now, before] = [seenBy(el), seenBy(was)];
		const around: El[] = [];
		for (let at = this.#holder.get(id); at; at = this.#holder.get(at))
			around.push(this.page.els[at] as El);
		const free =
			now.who === "all" && !around.some((el) => seenBy(el).who !== "all");
		return [
			...(now.who === "all" || now.who === before.who ? [] : [now.who]),
			...(now.times
				? [before.times ? ("other" as const) : ("at" as const)]
				: now.who === "all" && (before.times || before.who === "others")
					? [
							around.some((el) => seenBy(el).times)
								? ("other" as const)
								: ("always" as const),
						]
					: []),
			...(before.who === "alone" && free ? (["shared"] as const) : []),
		];
	}

	/** What a form, or what else writes records, takes that it did not, and what it takes no more. */
	#form(id: Id, el: El, was?: El): string[] {
		const { def, base, say } = this.all;
		const kindsOf = (ids: readonly Id[]) =>
			Names.quoted(
				ids.map(
					(id) =>
						[...def.kinds, ...(base?.def.kinds ?? [])].find(
							(kind) => kind.id === id,
						)?.name ?? id,
				),
				say,
			);
		const now = writtenBy(el, def);
		const before = was && base ? writtenBy(was, base.def) : [];
		const more = now.filter((id) => !before.includes(id));
		const less = before.filter((id) => !now.includes(id));
		const told = (words: string, kinds: readonly Id[]) =>
			kinds.length
				? [
						fill(words, {
							form: this.#names.one(id),
							kinds: kindsOf(kinds),
						}),
					]
				: [];
		return [
			...told(
				was
					? say("“{form}” records this too: {kinds}")
					: say("“{form}” records: {kinds}"),
				more,
			),
			...told(say("“{form}” does not record any more: {kinds}"), less),
		];
	}

	/** Where an element goes by a query that asks something else than the live one at that place. */
	#otherReads(id: Id, el: El, was: El) {
		const { base, def, say, world, state } = this.all;
		const days: string[] = [];
		const names: string[] = [];
		const places: string[] = [];
		let unseen = false;
		const swaps = base ? swapsOf(readsOf(was, base.def), readsOf(el, def)) : [];
		for (const { place, now, was: then } of swaps) {
			const [asks, asked] = [def.queries[now], base?.def.queries[then]];
			if (!asks || !asked || same(asks, asked)) continue;
			// The condition and the press have been told of as a whole.
			if (place.startsWith("visible/") && !same(el.visible, was.visible))
				continue;
			if (place.startsWith("on/") && !same(el.on, was.on)) continue;
			const part =
				el.type === "Numbers" ||
				(Array.isArray(el.props.queries) && el.props.queries.length > 1)
					? (state.data[now]?.name ?? now)
					: this.#names.one(id);
			if (!same(askedBy(asks), askedBy(asked))) {
				places.push(place.replace(/#\d+$/, ""));
				const only = same(
					{ ...askedBy(asks), days: 0 },
					{ ...askedBy(asked), days: 0 },
				);
				if (only && asks.days !== undefined)
					days.push(
						fill(say("Days that “{part}” covers now: {count}"), {
							part,
							count: asks.days,
						}),
					);
				else names.push(part);
			}
			const head = base && answerHead(base.def, asked, world.sources);
			const answer = state.data[now];
			if (now === then && asks.name !== asked.name && head && answer)
				unseen ||= this.#sameInk(id, {
					state: {
						...state,
						data: { ...state.data, [now]: { ...answer, name: head.name } },
					},
				});
		}
		return { days: [...new Set(days)], names, places, unseen };
	}

	/** What else of an element is not as it was, and the drawing hardly another for it. */
	#unseen(
		id: Id,
		el: El,
		was: El,
		told: readonly string[],
	): { marks: string[]; plain: boolean } {
		const marks = new Set<string>();
		let plain = false;
		for (const place of differing(restOf(was), restOf(el))) {
			const at = place.join("/");
			if (told.some((one) => at === one || at.startsWith(`${one}/`))) continue;
			// No number stands beside the line of a chart, however far it moves.
			const mark = this.#mark(id, el, at);
			if (mark) {
				marks.add(mark);
				continue;
			}
			plain ||=
				!!SAMPLED[el.type]?.test(at) ||
				this.#sameInk(id, {
					page: this.#withElement(id, asBefore(el, was, place)),
				});
		}
		return { marks: [...marks], plain };
	}
	/** The number a line of a chart stands at now. */
	#mark(id: Id, { type, props }: El, at: string): string | undefined {
		if (type !== "Chart") return undefined;
		const { goal, limit, query } = props as {
			goal?: number;
			limit?: number[];
			query: Id;
		};
		const { say, state } = this.all;
		const { as, unit } = state.data[query] ?? {};
		const value = (one: number) =>
			[numberText(one, { as }), unit].filter(Boolean).join(" ");
		const part = this.#names.one(id);
		if (at === "props/goal" && goal !== undefined)
			return fill(say("The goal of “{part}” will be {value}"), {
				part,
				value: value(goal),
			});
		if (at.startsWith("props/limit") && limit)
			return fill(say("The limit of “{part}” will be {value}"), {
				part,
				value: listed(
					limit.map((one) => numberText(one, { as })),
					say,
				),
			});
		return undefined;
	}
}

/** The kinds that a part makes or changes records of. */
function writtenBy({ type, props }: El, { queries }: SpaceDef): Id[] {
	const { kinds, adds, changes, add, query } = props as {
		kinds?: Id[];
		adds?: Id[];
		changes?: Id[];
		add?: boolean;
		query?: Id;
	};
	if (type === "Entry") return kinds ?? [];
	if (type === "Custom")
		return [...new Set([...(adds ?? []), ...(changes ?? [])])];
	const from = type === "List" && add ? queries[query ?? ""]?.from : undefined;
	return from === undefined ? [] : [from];
}

/** Who sees a part, and whether it comes and goes with what is recorded or chosen. */
function seenBy(el: El | undefined): {
	who: "all" | "alone" | "others";
	times: boolean;
} {
	const { visible } = el ?? {};
	if (!visible) return { who: "all", times: false };
	if (visible.$state !== "/me/owner") return { who: "all", times: true };
	const his =
		"eq" in visible ? visible.eq === true : "ne" in visible && !visible.ne;
	return { who: his ? "alone" : "others", times: false };
}
