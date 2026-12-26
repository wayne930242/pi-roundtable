import type { HelperKind } from "pi-roundtable";
import { type ConsolePresentation, message } from "../features.ts";
import { admitsKnight } from "./builder/knight-way.ts";
import type { BuilderApi } from "./builder/routes.ts";

export const BUILDER_ABOUT =
	"Makes a new Space or changes an existing one for its owner.";

/** The Builder keeps the talk and the receipt that a replay attaches to. */
export function spaceBuilder(
	builder: BuilderApi,
	linkOf: (id: string) => string,
	presentation: ConsolePresentation | undefined,
): HelperKind {
	return {
		name: "space-builder",
		private: true,
		displayName: message(presentation, "Space Builder"),
		about: BUILDER_ABOUT,
		guide: [
			"Call helper_create with preset space-builder, task and on.",
			"Set on to new for a new Space, a Space's id from space_list to change it, or new:<draft> to continue a draft. Use the exact value the Builder gives you.",
			"In task, describe the tool the owner wants in at most 2,000 characters. Do not paste records or private notes. Put all changes to one Space in one task.",
			"The Builder returns a link to the live version, a question, a drawing that needs approval, or a reason it could not finish. Answer a question with another call using the returned on and your answer as task. Ask the owner if you do not know.",
			"A waiting drawing is not live. Give the owner the link and ask them to press the build button on the page. Custom parts show only in Chrome on a computer.",
		].join("\n"),
		admits: admitsKnight,
		start: (job) => builder.ask(job, linkOf),
	};
}
