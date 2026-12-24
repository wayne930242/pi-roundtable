import type { El, Id, Press, SpaceDef } from "../types.ts";
import { scheduleIn } from "./draw.ts";
import { idsIn } from "./draw-seen.ts";
import { same } from "./fitness.ts";
import { fill, type Say } from "./say.ts";
import type { World } from "./world.ts";

/** What the presses of a plan would do in his name, whichever page they stand on. */

/** Of the words that are sent, so many characters. */
const SENT = 120;
const sent = (words: string): string => {
	const letters = [...words.replace(/\s+/g, " ").trim()];
	return letters.length > SENT
		? `${letters.slice(0, SENT).join("")}…`
		: letters.join("");
};

interface Acts {
	def: SpaceDef;
	/** The elements that are live, by the ids they have now. */
	before: ReadonlyMap<Id, El>;
	/** The page of the drawing, when it is a live one: there a press that only shows something counts too. */
	drawn: Id | undefined;
	world: World;
	say: Say;
}

export function actsOf({ def, before, drawn, world, say }: Acts): string[] {
	const quiet = (press: Press) => press.do !== "ask" && press.do !== "task";
	return def.pages.flatMap((page) =>
		idsIn(page, [...page.main, ...page.side]).flatMap((id): string[] => {
			const el = page.els[id];
			const was = before.get(id);
			if (!el) return [];
			const { press } = el.on ?? {};
			if (press && !same(press, was?.on?.press))
				return quiet(press) && page.id !== drawn
					? []
					: [pressText(press, `${el.props.label}`, { def, world, say })];
			if (el.type !== "Schedule" || el.props.schedule === was?.props.schedule)
				return [];
			return [
				fill(
					say("On “{page}” the schedule “{schedule}” can be paused or run"),
					{
						page: page.name,
						schedule: scheduleIn(world, say)(`${el.props.schedule}`),
					},
				),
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
				say("Pressing “{button}” starts a task for {knight}: {words}"),
				{
					button,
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
