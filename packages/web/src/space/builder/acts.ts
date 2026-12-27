import type { El, Id, Page, Press, SpaceDef } from "../types.ts";
import { scheduleIn } from "./draw.ts";
import { idsIn } from "./draw-seen.ts";
import { same } from "./fitness.ts";
import type { Compared } from "./on-page.ts";
import { fill, type Say } from "./say.ts";
import { speakingButtons } from "./unseen.ts";
import type { World } from "./world.ts";

/** What the presses of a page would do in his name. */

/** The words that are sent, on one line: all of them, for he agrees to all of them. */
const sent = (words: string): string => words.replace(/\s+/g, " ").trim();

interface Acts {
	def: SpaceDef;
	page: Page;
	/** The elements that are live, by the ids they have now. */
	before: ReadonlyMap<Id, El>;
	/** The page is new and drawn: a press that only shows something is seen there and does nothing else. */
	shown: boolean;
	world: World;
	say: Say;
}

/** A sentence for each element whose press is new or another one, by its id. */
export function actsOf({
	def,
	page,
	before,
	shown,
	world,
	say,
}: Acts): Map<Id, string> {
	const quiet = (press: Press) => press.do !== "ask" && press.do !== "task";
	const buttons = namesOf(page);
	const said = new Map<Id, string>();
	for (const id of idsIn(page, [...page.main, ...page.side])) {
		const el = page.els[id];
		const was = before.get(id);
		const { press } = el?.on ?? {};
		if (press && !same(press, was?.on?.press) && !(quiet(press) && shown))
			said.set(
				id,
				pressText(press, buttons.get(id) ?? "", { def, world, say }),
			);
		if (el?.type === "Schedule" && el.props.schedule !== was?.props.schedule)
			said.set(
				id,
				fill(say("The schedule “{schedule}” can be paused or run"), {
					schedule: scheduleIn(world, say)(`${el.props.schedule}`),
				}),
			);
	}
	return said;
}

/** Use the approval check, not a search through the drawing's prose. A changed
 * label or task input can require a press even when the message is unchanged. */
export function* buttonWords(
	plan: Pick<Compared, "name" | "def" | "base" | "show" | "world" | "say">,
) {
	const { base, show, say } = plan;
	// The Builder may rename a button or move it to another page. What it sends is then still live.
	const live = (base?.def.pages ?? [])
		.flatMap(({ els }) => Object.values(els))
		.map((el) => el.on?.press);
	for (const { page, id, press } of speakingButtons(plan, base, base?.def)) {
		const said = pressText(press, namesOf(page).get(id) ?? "", plan);
		yield {
			words:
				page.id === show
					? said
					: fill(say("On “{page}”: {said}"), { page: page.name, said }),
			changed: !live.some((was) => same(press, was)),
		};
	}
}

/** The buttons of a page by their words; of two with the same words, by what stands beside them too. */
function namesOf(page: Page): Map<Id, string> {
	const buttons = Object.entries(page.els).flatMap(([id, el]) =>
		el.on?.press
			? [{ id, ...(el.props as { label: string; about?: string }) }]
			: [],
	);
	return new Map(
		buttons.map(({ id, label, about }) => {
			const alike = buttons.filter((one) => one.label === label);
			if (alike.length < 2) return [id, label];
			const name = about ? `${about}: ${label}` : label;
			const twins = alike.filter((one) => one.about === about);
			return [
				id,
				twins.length < 2
					? name
					: `${name} (${twins.findIndex((one) => one.id === id) + 1})`,
			];
		}),
	);
}

function pressText(
	press: Press,
	button: string,
	{ def, world, say }: Pick<Acts, "def" | "world" | "say">,
): string {
	switch (press.do) {
		case "task":
			return fill(
				say(
					"Pressing “{button}” starts the task “{title}” for {knight}: {words}",
				),
				{
					button,
					title: sent(press.title),
					knight:
						world.knights.find(({ id }) => id === press.agent)?.name ??
						press.agent,
					words: sent(press.text),
				},
			);
		case "ask":
			return world.coordinator === undefined
				? fill(say("Pressing “{button}” sends in your name: {words}"), {
						button,
						words: sent(press.text),
					})
				: fill(say("Pressing “{button}” asks {knight}: {words}"), {
						button,
						knight: world.coordinator,
						words: sent(press.text),
					});
		case "page":
			return fill(say("Pressing “{button}” opens the page “{page}”"), {
				button,
				page: def.pages.find(({ id }) => id === press.page)?.name ?? "",
			});
		case "refresh":
			return fill(
				say("Pressing “{button}” fetches the newest numbers: {source}"),
				{
					button,
					source: world.sources[press.source]?.name ?? press.source,
				},
			);
		case "set":
			return fill(say("Pressing “{button}” changes what this page shows"), {
				button,
			});
	}
}
