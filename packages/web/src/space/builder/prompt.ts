import { type ConsolePresentation, message } from "../../features.ts";
import { answerHead } from "../answers.ts";
import type { Cloth, PlanState } from "../api-types.ts";
import type { Id, SpaceDef } from "../types.ts";
import { type Brief, objectOf } from "./reply.ts";
import type { World } from "./world.ts";

/** A row of the talk as the model reads it. */
export type Said =
	| { who: "owner" | "knight"; said: string }
	| { who: "you"; said: string }
	| { who: "you"; drew: string; became: PlanState };

export interface Asked {
	request: string;
	asked_by?: "knight";
	talk: Said[];
	/** The Space as it is live; none for a new one. */
	space?: { name: string; cloth: Cloth; def: SpaceDef };
	/** The plan that he is looking at. */
	drawn?: { will: string; def: SpaceDef; custom?: Record<Id, Brief> };
	world: World;
}
/** What was wrong with the last answer to the same request. */
export interface Retry {
	answer: string;
	wrong: string[];
}

/** An answer that is no JSON is quoted no further than this. */
const QUOTED = 2000;

/**
 * The one message of a call: a JSON object, so that nothing in it can end its own quotation. What
 * goes in is listed here key by key. No record, no value of a source, no name of a person and no
 * other conversation has a way in.
 */
export function messageOf(
	{ request, asked_by, talk, space, drawn, world }: Asked,
	retry?: Retry,
	presentation?: ConsolePresentation,
): string {
	return JSON.stringify({
		request,
		asked_by,
		words: {
			space: message(presentation, "Space"),
			helper: message(presentation, "Helper"),
			coordinator: world.coordinator,
		},
		talk,
		space: space
			? { name: space.name, cloth: space.cloth, definition: space.def }
			: null,
		...(space && {
			answers: Object.fromEntries(
				Object.entries(space.def.queries).map(([id, query]) => [
					id,
					answerHead(space.def, query, world.sources),
				]),
			),
		}),
		...(drawn && {
			drawn: {
				will: drawn.will,
				definition: drawn.def,
				...(drawn.custom && { custom: drawn.custom }),
			},
		}),
		knights: world.knights,
		schedules: world.schedules,
		sources: world.sources,
		...(retry && {
			your_answer: objectOf(retry.answer) ?? retry.answer.slice(0, QUOTED),
			wrong: retry.wrong,
		}),
	});
}
