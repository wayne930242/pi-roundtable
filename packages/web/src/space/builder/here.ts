import { answerHead } from "../answers.ts";
import type { Cloth } from "../api-types.ts";
import { sampleState } from "../sample.ts";
import { sharedView } from "../shared-view.ts";
import type { El, Id, Page, Query, SpaceDef, SpaceState } from "../types.ts";
import { actsOf } from "./acts.ts";
import {
	asBefore,
	differing,
	movedOn,
	outOfOrder,
	readsOf,
	renumbered,
	without,
} from "./compare.ts";
import { scheduleIn } from "./draw.ts";
import { idsIn } from "./draw-seen.ts";
import { elementsOf, same } from "./fitness.ts";
import { Names } from "./names.ts";
import { namesIn } from "./reply.ts";
import { fill, type Say } from "./say.ts";
import { sketch } from "./sketch.ts";
import type { World } from "./world.ts";

/**
 * What a plan does that its drawing cannot show and that no other list of `also` names: a sentence
 * for each, to be read before the press. It goes through every place at which the two definitions
 * differ and asks who tells of it. The drawing does where it would look otherwise without that one
 * change; for what is left, whatever it is, there is the plain sentence at the end.
 */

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

export function hereOf(all: Compared): string[] {
	const { def, base, show, world, say } = all;
	const page = def.pages.find(({ id }) => id === show);
	if (!page) throw new Error("the page to tell of is not there");
	const on = new OnPage(all, page);
	const told = on.told();
	const space = base ? ofSpace(all, base.def) : { said: [], plain: [] };
	const names = (names: readonly string[], words: string) =>
		Names.each(names, words, say);
	const said = [
		...actsOf({
			def,
			before: new Map([
				...(base ? elementsOf(base.def) : []),
				...Object.entries(on.live?.els ?? {}),
			]),
			drawn: on.live && show,
			world,
			say,
		}),
		...names(told.gone, say("This goes from the page: {parts}")),
		...told.forms,
		...names(told.at, say("Only there at times: {parts}")),
		...names(told.other, say("There at other times than now: {parts}")),
		...names(told.always, say("Always there from then on: {parts}")),
		...[told.alone, ...on.aloneElsewhere()].flatMap((parts) =>
			names(parts, say("Seen by you alone: {parts}")),
		),
		...names(told.others, say("Seen by others and not by you: {parts}")),
		...told.days,
		...names(
			told.reads,
			say("Going by other records or numbers than now: {parts}"),
		),
		...names(
			told.hidden,
			say("There too, though the drawing does not show it: {parts}"),
		),
		...space.said,
		...names(told.moved, say("In another place on the page: {parts}")),
		...names([...told.plain, ...space.plain], say("Changed as well: {parts}")),
	];
	return [...new Set(said)];
}

const COLOURS: Record<Cloth, (say: Say) => string> = {
	pine: (say) => say("pine green"),
	wine: (say) => say("wine red"),
	ink: (say) => say("ink blue"),
	bark: (say) => say("bark brown"),
};

/** What concerns no one page: names, the cover, the order, new kinds, and what no page has. */
function ofSpace(
	{ def, base, name, cloth, show, world, say }: Compared,
	live: SpaceDef,
): { said: string[]; plain: string[] } {
	const said: string[] = [];
	const plain: string[] = [];
	const quoted = (names: readonly string[]) => Names.quoted(names, say);
	if (name !== base?.name)
		said.push(fill(say("The Space will be called “{name}”"), { name }));
	if (cloth !== base?.cloth)
		said.push(
			fill(say("The cover gets another colour: {colour}"), {
				colour: COLOURS[cloth](say),
			}),
		);
	const [page, was] = [def, live].map(({ pages }) =>
		pages.find(({ id }) => id === show),
	);
	if (page && was) {
		if (page.name !== was.name)
			said.push(
				fill(say("The page “{before}” will be called “{name}”"), {
					before: was.name,
					name: page.name,
				}),
			);
		const rest = ({
			id: _i,
			name: _n,
			main: _m,
			side: _s,
			els: _e,
			...rest
		}: Page) => rest;
		if (!same(rest(page), rest(was))) plain.push(page.name);
	}
	const order = def.pages.map(({ id }) => id);
	const before = live.pages.flatMap(({ id }) => (order.includes(id) ? id : []));
	const expected = [...before, ...order.filter((id) => !before.includes(id))];
	if (!same(order, expected))
		said.push(
			fill(say("The pages stand in this order: {pages}"), {
				pages: quoted(def.pages.map(({ name }) => name)),
			}),
		);
	const kinds = new Set(live.kinds.map(({ id }) => id));
	said.push(
		...Names.each(
			def.kinds.flatMap(({ id, name }) => (kinds.has(id) ? [] : name)),
			say("A new kind of record: {parts}"),
			say,
		),
	);
	const turned = outOfOrder(
		[...kinds],
		def.kinds.map(({ id }) => id),
	);
	plain.push(
		...def.kinds.flatMap(({ id, name }) => (turned.includes(id) ? name : [])),
	);
	// A query that no page goes by, before or after, changes no part.
	const used = new Set([...namesIn(def.pages), ...namesIn(live.pages)]);
	const every = { ...live.queries, ...def.queries };
	for (const [id, query] of Object.entries(every))
		if (!used.has(id) && !same(def.queries[id], live.queries[id]))
			plain.push(answerHead(def, query, world.sources).name);
	const rest = ({
		v: _v,
		kinds: _k,
		queries: _q,
		pages: _p,
		...rest
	}: SpaceDef) => rest;
	if (!same(rest(def), rest(live))) plain.push(name);
	return { said, plain };
}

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

/** What of the page that is drawn is not to be seen there. */
class OnPage {
	/** The page as it is live, its parts under the ids that they have now. */
	readonly live: Page | undefined;
	readonly #again: Id[] = [];
	readonly #both: SpaceDef;
	readonly #names: Names;
	readonly #look: string;

	constructor(
		private readonly all: Compared,
		private readonly page: Page,
	) {
		const { def, base, show } = all;
		const live = base?.def.pages.find(({ id }) => id === show);
		if (live) {
			const now = renumbered(live, page);
			this.live = now.live;
			this.#again = now.renumbered;
		}
		this.#both = bothIn(def, base?.def);
		this.#names = this.#namesOn(page, all.state);
		this.#look = this.#looks(page);
	}

	#namesOn(page: Page, state: SpaceState): Names {
		const { world, say } = this.all;
		return new Names(page, { state, schedule: scheduleIn(world, say) }, say);
	}
	#looks(page: Page, state = this.all.state): string {
		const { world, say } = this.all;
		return sketch({
			def: this.#both,
			page,
			state,
			schedule: scheduleIn(world, say),
			say,
		}).svg;
	}
	/** Whether the page would look the same with this element in place of its own. */
	#looksSame(id: Id, el: El): boolean {
		const { page } = this;
		return (
			this.#looks({ ...page, els: { ...page.els, [id]: el } }) === this.#look
		);
	}

	told() {
		const { page, live } = this;
		const ids = idsIn(page, [...page.main, ...page.side]);
		const when = { at: [], other: [], always: [], alone: [], others: [] };
		const told = {
			...(when as Record<keyof typeof when, Id[]>),
			hidden: [] as Id[],
			plain: [...this.#again],
		};
		const forms: string[] = [];
		const days: string[] = [];
		const reads = new Set<string>();
		const alone = this.#newlyAlone(page, live);
		for (const id of ids) {
			const el = page.els[id];
			if (!el) continue;
			const was =
				live && Object.hasOwn(live.els, id) ? live.els[id] : undefined;
			const when = same(el.visible, was?.visible) ? undefined : whenOf(el, was);
			if (when) told[when].push(id);
			// Also what nobody else can open any more, by whatever change that is.
			if (when !== "alone" && alone.includes(id)) told.alone.push(id);
			if (!was) {
				if (this.#looks(without(page, id)) === this.#look) told.hidden.push(id);
				continue;
			}
			if (el.type !== was.type) {
				if (
					this.#looksSame(id, {
						...was,
						...(el.children && { children: el.children }),
					})
				)
					told.plain.push(id);
				continue;
			}
			if (el.type === "Entry" && !same(el.props.kinds, was.props.kinds))
				forms.push(this.#form(id, el));
			const other = this.#otherReads(id, el, was);
			days.push(...other.days);
			for (const name of other.names) reads.add(name);
			if (other.unseen || this.#unseen(id, el, was, other.places))
				told.plain.push(id);
		}
		const names = (ids: readonly Id[]) => this.#names.of(ids);
		return {
			at: names(told.at),
			other: names(told.other),
			always: names(told.always),
			alone: names(told.alone),
			others: names(told.others),
			hidden: names(told.hidden),
			plain: names([...new Set(told.plain)]),
			moved: names(live ? movedOn(page, live) : []),
			gone: this.#gone(),
			forms,
			days,
			reads: [...reads],
		};
	}

	/** What on a page is his alone from now on, and was not before. */
	#newlyAlone(page: Page, live: Page | undefined): Id[] {
		const { def, base } = this.all;
		// Only the drawn page can have been renumbered. Reuse the cached view
		// of the live definition for every comparison that uses its original ids.
		const original = base?.def;
		const was =
			original && live && live === this.live && this.#again.length
				? {
						...original,
						pages: original.pages.map((one) =>
							one.id === live.id ? live : one,
						),
					}
				: original;
		const before = live && was && sharedView(was).alone.get(live.id);
		const now = sharedView(def).alone.get(page.id) ?? [];
		return now.filter((id) => !before?.includes(id));
	}
	/** The same of each page that is not drawn, by name: what is changed here may close something there. */
	aloneElsewhere(): string[][] {
		const { def, base, state } = this.all;
		return def.pages.flatMap((page) => {
			if (page.id === this.page.id) return [];
			const live = base?.def.pages.find(({ id }) => id === page.id);
			return [this.#namesOn(page, state).of(this.#newlyAlone(page, live))];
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

	#form(id: Id, { props }: El): string {
		const { def, say } = this.all;
		const ids = props.kinds as Id[];
		const kinds = ids.map(
			(id) => def.kinds.find((kind) => kind.id === id)?.name ?? id,
		);
		return fill(
			say("“{form}” does not record what it does now, but: {kinds}"),
			{ form: this.#names.one(id), kinds: Names.quoted(kinds, say) },
		);
	}

	/** Where an element goes by a query that asks something else than the live one at that place. */
	#otherReads(id: Id, el: El, was: El) {
		const { base, def, say, world } = this.all;
		const days: string[] = [];
		const names: string[] = [];
		const places: string[] = [];
		let unseen = false;
		const own = ({ children: _c, ...el }: El) => el;
		const before = base ? readsOf(own(was), base.def) : new Map<string, Id>();
		for (const [place, now] of readsOf(own(el), def)) {
			const then = before.get(place);
			const [asks, asked] = [def.queries[now], base?.def.queries[then ?? ""]];
			if (!asks || !asked || same(asks, asked)) continue;
			// The condition and the press have been told of as a whole.
			if (place.startsWith("visible/") && !same(el.visible, was.visible))
				continue;
			if (place.startsWith("on/") && !same(el.on, was.on)) continue;
			const part =
				el.type === "Numbers" ||
				(Array.isArray(el.props.queries) && el.props.queries.length > 1)
					? (this.all.state.data[now]?.name ?? now)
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
			const answer = this.all.state.data[now];
			if (now === then && asks.name !== asked.name && head && answer)
				unseen ||=
					this.#looks(this.page, {
						...this.all.state,
						data: {
							...this.all.state.data,
							[now]: { ...answer, name: head.name },
						},
					}) === this.#look;
		}
		return { days: [...new Set(days)], names, places, unseen };
	}

	/** Whether anything else of an element is not as it was, and the drawing no other for it. */
	#unseen(id: Id, el: El, was: El, told: readonly string[]): boolean {
		for (const place of differing(restOf(was), restOf(el))) {
			const at = place.join("/");
			if (told.some((one) => one === at)) continue;
			if (el.type === "Entry" && at.startsWith("props/kinds")) continue;
			if (SAMPLED[el.type]?.test(at)) return true;
			if (this.#looksSame(id, asBefore(el, was, place))) return true;
		}
		return false;
	}
}

type When = "at" | "other" | "always" | "alone" | "others";
/** Which word a new condition has. Whose the Space is never changes, so that is no matter of time. */
function whenOf({ visible }: El, was: El | undefined): When {
	if (!visible) return "always";
	if (visible.$state !== "/me/owner") return was?.visible ? "other" : "at";
	const his =
		"eq" in visible ? visible.eq === true : "ne" in visible && !visible.ne;
	return his ? "alone" : "others";
}
