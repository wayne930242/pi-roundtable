import { answerHead, numberText } from "../answers.ts";
import type { Cloth } from "../api-types.ts";
import { sampleState } from "../sample.ts";
import type { El, Id, Page, SpaceDef, SpaceState } from "../types.ts";
import { asBefore, differing, readsOf, swapsOf, without } from "./compare.ts";
import { scheduleIn } from "./draw.ts";
import { idsIn } from "./draw-seen.ts";
import { same } from "./fitness.ts";
import { formTexts, readTexts } from "./forms.ts";
import { alike, inkOf } from "./look.ts";
import {
	askedBy,
	elsewhere,
	type Met,
	metOn,
	partsIn,
	sameParts,
	type When,
	whenOf,
} from "./met.ts";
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

/** What an element is beside its place, its conditions, its rows and its press, which have words of their own. */
function restOf({
	children: _c,
	visible: _v,
	repeat: _r,
	on,
	...el
}: El): object {
	const { press: _p, ...others } = on ?? {};
	return { ...el, ...(Object.keys(others).length && { on: others }) };
}
/** What a drawing only has samples of, so that it looks otherwise and still does not tell. */
const SAMPLED: Partial<Record<El["type"], RegExp>> = {
	Table: /^props\/columns\b/,
	List: /^props\/(text|check)$/,
};
type Told = Record<
	When | "each" | "once" | "hidden" | "turned" | "moved" | "plain",
	Id[]
>;

/** What of one page he cannot see in the drawing. Of a page that is not drawn, that is all of it. */
export class OnPage {
	readonly #drawn: boolean;
	readonly #both: SpaceDef;
	readonly #names: Names;
	/** What the parts are called on the live page. */
	readonly #were: Names | undefined;
	#look: string | undefined;
	readonly #inked = new Map<Id, string>();
	readonly #met: ReadonlyMap<Id, Met>;
	/** The live parts that are still there, each under the id it has now. */
	readonly #before: ReadonlyMap<Id, Met>;

	constructor(
		private readonly all: Compared,
		private readonly page: Page,
		/** The page as it is live, its parts under the ids that they have now. */
		private readonly live: Page | undefined,
	) {
		this.#drawn = page.id === all.show;
		this.#both = bothIn(all.def, all.base?.def);
		this.#names = this.#namesOn(page, all.state);
		this.#met = metOn(page, all.def, live);
		const { base, world } = all;
		if (live && base) {
			const were = this.#namesOn(
				live,
				sampleState(base.def, { sources: world.sources }),
			);
			this.#were = were;
			// Another kind of part by another name is no more the live one, whatever its id.
			const isStill = (id: Id) =>
				this.#met.has(id) &&
				(page.els[id]?.type === live.els[id]?.type ||
					this.#names.one(id) === were.one(id));
			this.#before = new Map(
				[...metOn(live, base.def, page)].filter(([id]) => isStill(id)),
			);
		} else this.#before = new Map();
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
			nobody: [],
			shared: [],
			each: [],
			once: [],
			hidden: [],
			turned: [],
			moved: [],
			plain: [],
		};
		const forms: string[] = [];
		const marks: string[] = [];
		const days: string[] = [];
		const reads = new Set<string>();
		/** Where a sentence that says more than that something changed names a part already. */
		const named = new Set<Id>();
		for (const [id, met] of this.#met) {
			const el = page.els[id] as El;
			const before = this.#before.get(id);
			const was = before && live?.els[id];
			for (const one of whenOf(met, before)) {
				told[one].push(id);
				named.add(id);
			}
			if (was && met.rows !== before.rows) {
				if (met.rows && before.rows) reads.add(this.#names.one(id));
				else told[met.rows ? "each" : "once"].push(id);
				named.add(id);
			}
			// The drawing has the fields of a new form, and of a custom part nothing but its title.
			const form =
				was || !this.#drawn || el.type === "Custom"
					? this.#form(id, el, was)
					: [];
			forms.push(...form);
			if (!was) {
				// Its press, or what it records, says already that it is there.
				if (!this.#drawn && (form.length || acting.has(id))) continue;
				if (this.#isHidden(id)) told.hidden.push(id);
				continue;
			}
			if (el.type !== was.type) {
				if (this.#sameInk(id, { page: this.#withElement(id, was) }))
					told.turned.push(id);
				continue;
			}
			const other = this.#otherReads(id, el, was);
			days.push(...other.days);
			for (const name of other.names) reads.add(name);
			const rest = this.#unseen(id, el, was, [
				...other.places,
				...(form.length
					? ["props/kinds", "props/adds", "props/changes", "props/reads"]
					: []),
			]);
			marks.push(...rest.marks);
			if (
				other.unseen ||
				rest.plain ||
				(!same(el.visible, was.visible) && !named.has(id))
			)
				told.plain.push(id);
		}
		const headings = this.#headings();
		const gone = this.#gone(headings.lost);
		this.#boxes(told, named, { gone: gone.headings, same: headings.same });
		const { moved, laid } = elsewhere(this.#met, this.#before);
		told.moved = moved;
		told.plain.push(...laid.filter((id) => !named.has(id)));
		const names = (ids: readonly Id[]) => this.#together(ids);
		const each = (words: string, parts: readonly string[]) =>
			Names.each([...new Set(parts)], words, say);
		return [
			...each(
				say("This goes from the page: {parts}"),
				this.#were?.of(gone.parts) ?? [],
			),
			...each(
				say("Without this heading from then on: {parts}"),
				gone.headings.flatMap((id) => this.#were?.title(id) ?? []),
			),
			...forms,
			...each(say("Only there at times: {parts}"), names(told.at)),
			...each(say("There at other times than now: {parts}"), names(told.other)),
			...each(say("Always there from then on: {parts}"), names(told.always)),
			...each(say("Seen by you alone: {parts}"), names(told.alone)),
			...each(
				say("Seen by others and not by you: {parts}"),
				names(told.others),
			),
			...each(say("Seen by nobody from then on: {parts}"), names(told.nobody)),
			...each(
				say("Seen by others too from then on: {parts}"),
				names(told.shared),
			),
			...each(say("There once for each record: {parts}"), names(told.each)),
			...each(say("There only once from then on: {parts}"), names(told.once)),
			...marks,
			...days,
			...each(say("Going by other records or numbers than now: {parts}"), [
				...reads,
			]),
			...each(
				say("There too, though the drawing does not show it: {parts}"),
				names(told.hidden),
			),
			...each(
				say("Another kind of part than now: {parts}"),
				names(told.turned),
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

	#titleIn(names: Names | undefined, page: Page | undefined, id: Id) {
		return page?.els[id]?.children && names?.title(id);
	}
	/**
	 * The live boxes that have their heading no more, and those of this page that have it instead: one
	 * of each that read the same is one heading, over another box.
	 */
	#headings(): { lost: Id[]; same: Id[] } {
		const { page, live } = this;
		const now = (id: Id) => this.#titleIn(this.#names, page, id);
		const was = (id: Id) => this.#titleIn(this.#were, live, id);
		const others = (at?: Page) =>
			Object.keys(at?.els ?? {}).filter((id) => now(id) !== was(id));
		const lost = others(live).filter((id) => was(id) !== undefined);
		const same = others(page).filter((id) => {
			const title = now(id);
			const at = lost.findIndex((one) => was(one) === title);
			return at >= 0 && lost.splice(at, 1).length > 0;
		});
		return { lost, same };
	}
	/** What is not there any more, and the boxes whose heading goes while their parts stay. */
	#gone(lost: readonly Id[]): { parts: Id[]; headings: Id[] } {
		const { page, live } = this;
		if (!live) return { parts: [], headings: [] };
		const isGone = (id: Id) => !this.#before.has(id);
		const headings: Id[] = [];
		const parts: Id[] = [];
		for (const id of idsIn(live, [...live.main, ...live.side])) {
			if (!live.els[id]?.children) {
				if (isGone(id)) parts.push(id);
			} else if (lost.includes(id)) {
				if (partsIn(live, id).every(isGone)) parts.push(id);
				// One that has another title now is told of on the page as it will be.
				else if (this.#titleIn(this.#names, page, id) === undefined)
					headings.push(id);
			}
		}
		return { parts, headings };
	}
	/** What boxes have of their own and their parts do not show: a heading, and how they look. */
	#boxes(
		told: Told,
		named: ReadonlySet<Id>,
		/** Those whose heading goes, and those that have one of a box that is gone. */
		headings: { gone: readonly Id[]; same: readonly Id[] },
	): void {
		const { page, live } = this;
		for (const id of idsIn(page, [...page.main, ...page.side])) {
			const el = page.els[id];
			if (!el?.children) continue;
			const was = live?.els[id]?.children && live.els[id];
			const title = this.#names.title(id);
			if (!was) {
				if (title === undefined) continue;
				if (headings.same.includes(id)) told.plain.push(id);
				else if (this.#isHidden(id)) told.hidden.push(id);
				continue;
			}
			if (headings.gone.includes(id)) continue;
			const before = { ...was, children: el.children };
			const unseen =
				el.type === was.type
					? this.#unseen(id, el, was, []).plain
					: this.#sameInk(id, { page: this.#withElement(id, before) });
			// A condition is told of the parts that come and go by it, if there is one.
			const idle =
				!same(el.visible, was.visible) &&
				!partsIn(page, id).some((id) => named.has(id));
			if (unseen || idle) told.plain.push(id);
		}
	}

	/** Whether a part that was not there is in no ink on the drawing; of a box, what is its own and not in it. */
	#isHidden(id: Id): boolean {
		if (!this.#drawn) return true;
		const { page } = this;
		const el = page.els[id];
		this.#look ??= this.#looks(page);
		const bare = el?.children
			? this.#withElement(id, { ...el, type: "Stack", props: {} })
			: without(page, id);
		return this.#looks(bare) === this.#look;
	}

	/**
	 * The names of these parts. A heading stands for all that is under it when that is what stood
	 * under it before: what else is there now, he would not know of.
	 */
	#together(ids: readonly Id[]): string[] {
		const { page, live } = this;
		const wanted = new Set(ids);
		const walk = (ids: readonly Id[]): Id[] =>
			ids.flatMap((id) => {
				const { children } = page.els[id] ?? {};
				if (!children) return wanted.has(id) ? id : [];
				const parts = partsIn(page, id);
				const title = this.#names.title(id);
				if (
					live &&
					title !== undefined &&
					title === this.#titleIn(this.#were, live, id) &&
					sameParts(parts, partsIn(live, id)) &&
					parts.every((id) => wanted.has(id))
				)
					return id;
				return [...(wanted.has(id) ? [id] : []), ...walk(children)];
			});
		return this.#names.of(walk([...page.main, ...page.side]));
	}

	/** What a form, or what else writes records, takes that it did not, and what it takes no more. */
	#form(id: Id, el: El, was?: El): string[] {
		const { def, base, say, world } = this.all;
		const before = was && base && { el: was, def: base.def };
		const nameIn = (def: SpaceDef) => (query: Id) => {
			const asked = def.queries[query];
			return asked ? answerHead(def, asked, world.sources).name : query;
		};
		const name = this.#names.one(id);
		return [
			...formTexts(name, { el, def }, before, say),
			...readTexts(
				name,
				{ el, def },
				before,
				{ now: nameIn(def), was: nameIn(base?.def ?? def) },
				say,
			),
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
			// The press has been told of as a whole.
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
			if (now === then && head && answer && answer.name !== head.name)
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
		if (at === "props/goal" && goal === undefined)
			return fill(say("“{part}” has no goal any more"), { part });
		if (at === "props/limit" && !limit)
			return fill(say("“{part}” has no limit any more"), { part });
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
