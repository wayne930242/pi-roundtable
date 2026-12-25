import { expect, test } from "bun:test";
import {
	asked,
	boxChanges,
	boxes,
	guarded,
	nameOf,
} from "../../testing/boxes-space.ts";
import {
	baseOf,
	pageOf,
	sameTold,
	thought,
	toldBy,
	wholeAnswer,
} from "../../testing/builder-told.ts";
import type { Id, Page, SpaceDef, VisibleWhen } from "../types.ts";
import { same } from "./fitness.ts";

/**
 * Each part is put into other boxes, taken out of them, and swapped under its id. What is told is
 * held against what he would meet, worked out here a second time from the two pages alone.
 */

interface Stands {
	name: string;
	type: string;
	/** The headings it stands under. */
	under: string[];
	/** At which of `TIMES` it is there. */
	when: string;
	rows: string;
	place: string;
}
const PLAIN = ["Stack", "Grid", "Section"];
const ALWAYS = "111111";
/** How many walks there are, and who looks: every answer that the conditions of these Spaces ask for. */
const TIMES = [3, 20, 60].flatMap((n) =>
	[true, false].map((owner) => ({ n, owner })),
);
const isThere = (
	visible: VisibleWhen | undefined,
	{ n, owner }: (typeof TIMES)[number],
): boolean => {
	if (!visible) return true;
	if ("eq" in visible) return owner === visible.eq;
	return "lt" in visible && n < visible.lt;
};
function standsOn(page: Page): Map<Id, Stands> {
	const found = new Map<Id, Stands>();
	const walk = (id: Id, over: Omit<Stands, "name" | "type">) => {
		const el = page.els[id];
		if (!el) return;
		const here = {
			under: [...over.under, ...(el.children ? [nameOf(el)] : [])],
			when: TIMES.map((time, at) =>
				over.when[at] === "1" && isThere(el.visible, time) ? "1" : "0",
			).join(""),
			rows: over.rows + (el.repeat ? el.repeat.query : ""),
			place:
				el.children && !PLAIN.includes(el.type)
					? `${over.place}/${id}`
					: over.place,
		};
		if (!el.children)
			found.set(id, { name: nameOf(el), type: el.type, ...here });
		for (const [n, child] of (el.children ?? []).entries())
			walk(child, {
				...here,
				place: el.type === "Tabs" ? `${here.place}${n}` : here.place,
			});
	};
	for (const column of ["main", "side"] as const)
		for (const id of page[column])
			walk(id, { under: [], when: ALWAYS, rows: "", place: column });
	return found;
}

const WHEN = /^(Only there at times|There at other times|Always there|Seen by)/;
const OFTEN = /^(There once for each|There only once|Going by other)/;
const PLACE = /^In another place/;
const KIND = /^(Another kind of part|This goes from|“.+” (records|does not))/;
const GOES = /^This goes from/;

/** What is wrong with what is told of the page. */
function wrongIn(was: Page, now: Page, said: readonly string[]): string[] {
	const [before, after] = [standsOn(was), standsOn(now)];
	const wrong: string[] = [];
	const names = (which: RegExp, name: string) =>
		said.some((one) => which.test(one) && one.includes(`“${name}”`));
	// Of many names only the first are told, and how many more there are.
	const cut = (which: RegExp) =>
		said.some((one) => which.test(one) && / and \d+ more$/.test(one));
	const there = [...after.values()].flatMap(({ name, under }) => [
		name,
		...under,
	]);
	for (const name of there)
		if (names(GOES, name)) wrong.push(`${name} does not go`);
	for (const [id, one] of after) {
		const old = before.get(id);
		if (!old) continue;
		const told = (which: RegExp) =>
			cut(which) ||
			[one.name, old.name, ...one.under].some((name) => names(which, name));
		const must = (
			what: string,
			differs: boolean,
			which: RegExp,
			only = true,
		) => {
			if (differs && !told(which)) wrong.push(`${one.name}: ${what} untold`);
			if (only && !differs && names(which, one.name))
				wrong.push(`${one.name}: ${what} is as it was`);
		};
		must("kind", one.type !== old.type, KIND);
		// Another part by another name: that it is there at all is the news.
		if (one.type !== old.type && one.name !== old.name) continue;
		must("when", one.when !== old.when, WHEN);
		must("how often", one.rows !== old.rows, OFTEN);
		must(
			"where",
			one.place !== old.place && one.type === old.type,
			PLACE,
			false,
		);
	}
	return wrong;
}

async function told(live: SpaceDef, def: SpaceDef, drawn: Id) {
	const made = await thought({
		answers: [wholeAnswer(def, drawn, { base: live })],
		base: baseOf(live),
	});
	return made.thought && "plan" in made.thought ? made.thought.plan : undefined;
}

for (const [name, live] of [
	["plain boxes", boxes],
	["boxes with conditions", guarded],
] as const)
	for (const drawn of ["one", "two"])
		test(`${name}: what differs for him is told, and nothing else, with page “${drawn}” drawn`, async () => {
			const honest = structuredClone(live);
			asked(drawn, 40)(honest);
			const alone = await told(live, honest, drawn);
			if (!alone) throw new Error("the honest plan does not fit");
			const lead = drawn === "one" ? "" : `On “${pageOf(live, "one").name}”: `;
			const wrong: string[] = [];
			let made = 0;
			for (const change of boxChanges(live, "one")) {
				const def = structuredClone(honest);
				change.make(def);
				// Put last where it stood last already.
				if (same(def, honest)) continue;
				const plan = await told(live, def, drawn);
				if (!plan) continue;
				made++;
				expect(plan.show).toBe(drawn);
				const said = plan.also.here.flatMap((one) =>
					one.startsWith(lead) ? one.slice(lead.length) : [],
				);
				if (sameTold(toldBy(plan), toldBy(alone)))
					wrong.push(`${change.name}: nothing is told`);
				// On the drawing he sees himself what kind of part it is.
				for (const one of wrongIn(
					pageOf(live, "one"),
					pageOf(plan.def, "one"),
					said,
				))
					if (!(drawn === "one" && one.endsWith("kind untold")))
						wrong.push(`${change.name}: ${one}`);
			}
			expect(wrong).toEqual([]);
			expect(made).toBeGreaterThan(300);
		}, 120_000);
