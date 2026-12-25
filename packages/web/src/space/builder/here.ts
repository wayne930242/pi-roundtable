import { answerHead } from "../answers.ts";
import type { Cloth } from "../api-types.ts";
import { sharedView } from "../shared-view.ts";
import type { Id, Page, SpaceDef } from "../types.ts";
import { actsOf } from "./acts.ts";
import { outOfOrder, renumbered } from "./compare.ts";
import { unsaid } from "./defaults.ts";
import { elementsOf, same } from "./fitness.ts";
import { partsIn } from "./met.ts";
import { Names } from "./names.ts";
import { type Compared, OnPage } from "./on-page.ts";
import { namesIn } from "./reply.ts";
import { fill, type Say } from "./say.ts";

/**
 * What a plan does that its drawing cannot show and that no other list of `also` names: a sentence
 * for each, to be read before the press. It goes through every place at which the two definitions
 * differ and asks who tells of it. The drawing does where it would look otherwise without that one
 * change; for what is left, whatever it is, there is the plain sentence at the end.
 */

/** Compare the parts inside closed boxes, just as we do for conditions on the boxes. */
function aloneOn(page: Page, ids: readonly Id[] = []): Id[] {
	return ids.flatMap((id) =>
		page.els[id]?.children ? partsIn(page, id) : [id],
	);
}
export function hereOf(compared: Compared): string[] {
	const { base: live } = compared;
	const all: Compared = {
		...compared,
		def: unsaid(compared.def),
		...(live && { base: { ...live, def: unsaid(live.def) } }),
	};
	const { def, base, show, say } = all;
	const drawn = def.pages.find(({ id }) => id === show);
	if (!drawn) throw new Error("the page to tell of is not there");
	const before = new Map(base && elementsOf(base.def));
	// Read the two original definitions once, before defaults and matched ids change them.
	const alone = sharedView(compared.def).alone;
	const was = live && sharedView(live.def).alone;
	const pages = new Map<Page, OnPage>();
	for (const page of def.pages) {
		const old = base?.def.pages.find(({ id }) => id === page.id);
		const ids = new Map<Id, Id>();
		const prior = old && renumbered(old, page, ids);
		for (const [id, el] of Object.entries(prior?.els ?? {})) before.set(id, el);
		const his = new Set(
			old && aloneOn(old, was?.get(page.id)).map((id) => ids.get(id) ?? id),
		);
		const newly = aloneOn(page, alone.get(page.id)).filter(
			(id) => !his.has(id),
		);
		pages.set(page, new OnPage(all, page, prior, newly));
	}
	const saidOn = (page: Page) => {
		const on = pages.get(page) as OnPage;
		const acts = actsOf({
			def,
			page,
			before,
			shown: page === drawn && !on.live,
			world: all.world,
			say,
		});
		const rest =
			page === drawn || on.live ? on.told(new Set(acts.keys())) : on.forms();
		return [...new Set([...acts.values(), ...rest])];
	};
	const space = base ? ofSpace(all, base.def) : { said: [], plain: [] };
	const names = (names: readonly string[], words: string) =>
		Names.each(names, words, say);
	return [
		...saidOn(drawn),
		...space.said,
		...names(space.plain, say("Changed as well: {parts}")),
		// Of any other page he sees nothing, so each sentence says which one it is about.
		...def.pages
			.filter((page) => page !== drawn)
			.flatMap((page) =>
				saidOn(page).map((said) =>
					fill(say("On “{page}”: {said}"), { page: page.name, said }),
				),
			),
	];
}

const COLOURS: Record<Cloth, (say: Say) => string> = {
	pine: (say) => say("pine green"),
	wine: (say) => say("wine red"),
	ink: (say) => say("ink blue"),
	bark: (say) => say("bark brown"),
};

/** What concerns no one page: names, the cover, the order, new kinds, and what no page has. */
function ofSpace(
	{ def, base, name, cloth, world, say }: Compared,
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
	const rest = ({
		id: _i,
		name: _n,
		main: _m,
		side: _s,
		els: _e,
		...rest
	}: Page) => rest;
	for (const page of def.pages) {
		const was = live.pages.find(({ id }) => id === page.id);
		if (!was) continue;
		if (page.name !== was.name)
			said.push(
				fill(say("The page “{before}” will be called “{name}”"), {
					before: was.name,
					name: page.name,
				}),
			);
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
	const others = ({
		v: _v,
		kinds: _k,
		queries: _q,
		pages: _p,
		...rest
	}: SpaceDef) => rest;
	if (!same(others(def), others(live))) plain.push(name);
	return { said, plain };
}
