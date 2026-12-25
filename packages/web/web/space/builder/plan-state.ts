import type { PlanSeen, PlanTurn, TalkTurn } from "../../../src/api-types.ts";

// What the state of a plan means for the page.

export const isPlan = (turn: TalkTurn): turn is PlanTurn =>
	turn.kind === "plan";

export const atWork = (turn: TalkTurn | undefined): boolean =>
	turn?.kind === "plan" &&
	(turn.state === "thinking" || turn.state === "building");

/** What is being put up, or is up, cannot be stopped. */
export const atSwap = (turn: PlanTurn | undefined): boolean =>
	turn?.state === "live" || (turn?.state === "building" && !turn.may);

/** Whether a plan still is what was seen of it. */
export const isAs = (turn: PlanTurn, saw: PlanSeen): boolean =>
	turn.state === saw.state && turn.mark === saw.mark;

/** What of a plan stands on the page: a press on it is about that and nothing newer. */
export const seenOf = ({ state, mark }: PlanTurn): PlanSeen => ({
	state,
	...(mark !== undefined && { mark }),
});
