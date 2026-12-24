import type { SQL } from "bun";
import type { Completions } from "pi-roundtable";
import type { Planned } from "../space/builder/plan.ts";
import { type Base, type Thought, think } from "../space/builder/think.ts";
import type { World } from "../space/builder/world.ts";
import { healthHost } from "../space/example/health.ts";
import { readingHost } from "../space/fixtures/defs/every-part.ts";
import type { SpaceDef } from "../space/types.ts";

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
}
/** Lets the Builder think with a model that has these answers ready; `wrong` is what it was told of each. */
export async function thought({
	answers,
	base,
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
		world,
	};
	try {
		return {
			wrong,
			thought: await think(asked, base, {
				// Every query over no record: nothing here depends on what that answers.
				sql: { begin: async () => undefined } as unknown as SQL,
				completions,
				model: "test",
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
export async function planOf(answer: object, base?: Base): Promise<Planned> {
	const { wrong, thought: made } = await thought({
		answers: [answer],
		...(base && { base }),
	});
	if (!made || !("plan" in made)) throw new Error(JSON.stringify(wrong));
	return made.plan;
}

/** The picture without telling ink from pale: only what is truly drawn. */
export const drawnOnly = (svg: string): string =>
	svg.replaceAll('<g class="old">', "").replaceAll("</g>", "");
/** Everything a person sees of a plan before the press, save the model's own sentence. */
export const toldBy = ({ drops, also, drawing }: Planned): string =>
	JSON.stringify([drops, also, drawnOnly(drawing.svg)]);
