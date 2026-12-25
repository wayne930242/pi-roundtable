import type { SQL } from "bun";
import type { Completions } from "pi-roundtable";
import { alike, inkOf } from "../space/builder/look.ts";
import type { Planned } from "../space/builder/plan.ts";
import { type Base, type Thought, think } from "../space/builder/think.ts";
import type { World } from "../space/builder/world.ts";
import { health, healthHost } from "../space/example/health.ts";
import { readingHost } from "../space/fixtures/defs/every-part.ts";
import type { El, Id, Page, Press, SpaceDef } from "../space/types.ts";

/** What the example Spaces name, and one more of each for a change to name instead. */
export const world: World = {
	sources: { ...healthHost.sources, ...readingHost.sources },
	knights: [
		{ id: "health", name: "Nurse" },
		{ id: "librarian", name: "Librarian" },
	],
	schedules: [
		{ id: "daily-recovery", title: "Every morning" },
		{ id: "weekly", title: "Every week" },
	],
	coordinator: "Guide",
};

export const baseOf = (def: SpaceDef): Base => ({
	cur: 1,
	from: 1,
	name: "Mine",
	cloth: "pine",
	def,
	past: [],
});

/** An answer that has every page, kind and query of a definition in full. */
export const wholeAnswer = (
	def: SpaceDef,
	show: string | undefined,
	{ base, ...more }: { base?: SpaceDef; name?: string; cloth?: string } = {},
) => {
	const there = new Set(def.pages.map(({ id }) => id));
	const gone = (base?.pages ?? []).filter(({ id }) => !there.has(id));
	return {
		will: "It will be so.",
		did: "Is so",
		...(!base && { name: "Mine" }),
		...more,
		kinds: def.kinds,
		queries: def.queries,
		pages: def.pages,
		drop: gone.map(({ id }) => id),
		show: there.has(show ?? "") ? show : def.pages[0]?.id,
		notes: [],
	};
};

export interface Asking {
	/** What the model says each time it is asked; after the last one it is silent. */
	answers: object[];
	base?: Base;
	/** The host can try the code of a custom part. */
	checker?: true;
}
/** Lets the Builder think with a model that has these answers ready; `wrong` is what it was told of each. */
export async function thought({
	answers,
	base,
	checker,
}: Asking): Promise<{ wrong: string[][]; thought?: Thought }> {
	const wrong: string[][] = [];
	const left = [...answers];
	const completions = {
		complete: async ({ text }: { text: string }) => {
			const asked = JSON.parse(text) as { wrong?: string[] };
			if (asked.wrong) wrong.push(asked.wrong);
			const next = left.shift();
			if (!next) throw new Error("the model has no other answer");
			return JSON.stringify(next);
		},
	} as unknown as Completions;
	const asked = {
		request: "Change it",
		talk: [],
		...(base && { space: base }),
		world: { ...world, ...(checker && { checker }) },
	};
	try {
		return {
			wrong,
			thought: await think(asked, base, {
				// Every query over no record: nothing here depends on what that answers.
				sql: { begin: async () => undefined } as unknown as SQL,
				completions,
				model: "test",
				calls: 0,
				presentation: undefined,
				signal: new AbortController().signal,
				failed() {},
			}),
		};
	} catch (error) {
		if (left.length || !wrong.length) throw error;
		return { wrong };
	}
}

/** The plan that comes of one answer. */
export async function planOf(
	answer: object,
	base?: Base,
	checker?: true,
): Promise<Planned> {
	const { wrong, thought: made } = await thought({
		answers: [answer],
		...(checker && { checker }),
		...(base && { base }),
	});
	if (!made || !("plan" in made)) throw new Error(JSON.stringify(wrong));
	return made.plan;
}

/** Everything a person sees of a plan before the press, save the model's own sentence: words, and ink. */
export const toldBy = ({ drops, also, drawing }: Planned) => ({
	words: JSON.stringify([drops, also]),
	ink: inkOf(drawing.svg),
});
export const sameTold = (
	one: ReturnType<typeof toldBy>,
	other: ReturnType<typeof toldBy>,
): boolean => one.words === other.words && alike(one.ink, other.ink);

// ── Changes to a live Space, by hand ──

export type Change = (def: SpaceDef) => void;
export const changed = (def: SpaceDef, ...changes: Change[]): SpaceDef => {
	const next = structuredClone(def);
	for (const change of changes) change(next);
	return next;
};
export const pageOf = (def: SpaceDef, id: Id): Page => {
	const page = def.pages.find((page) => page.id === id);
	if (!page) throw new Error(`no page ${id}`);
	return page;
};
export const elOf = (def: SpaceDef, id: Id): El => {
	const el = def.pages.flatMap(({ els }) => els[id] ?? [])[0];
	if (!el) throw new Error(`no element ${id}`);
	return el;
};
export const text = (words: string): El => ({
	type: "Text",
	props: { text: words },
});
/** The one thing he asked for. */
export const hello =
	(page: Id, first = false): Change =>
	(def) => {
		const { main, els } = pageOf(def, page);
		els.hello = text("Sit down first.");
		if (first) main.unshift("hello");
		else main.push("hello");
	};
export const take =
	(page: Id, ...ids: Id[]): Change =>
	(def) => {
		const on = pageOf(def, page);
		for (const id of ids) delete on.els[id];
		on.main = on.main.filter((id) => !ids.includes(id));
		on.side = on.side.filter((id) => !ids.includes(id));
	};
export const press =
	(id: Id, press: Press): Change =>
	(def) => {
		elOf(def, id).on = { press };
	};

/** The plan that comes of these changes to a live Space. */
export const plan = (
	live: SpaceDef,
	show: Id,
	changes: Change[],
	more: { name?: string; cloth?: string } = {},
) =>
	planOf(
		wholeAnswer(changed(live, ...changes), show, { base: live, ...more }),
		baseOf(live),
	);
export const hereOf = async (...asked: Parameters<typeof plan>) =>
	(await plan(...asked)).also.here;
export const named = (id: Id, def = health) => {
	const { title, label } = elOf(def, id).props;
	return `“${title ?? label}”`;
};
