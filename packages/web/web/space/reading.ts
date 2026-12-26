import type { SpaceData, SpaceView } from "../../src/api-types.ts";

export const MARK_MS = 1900;
export const FRESH_MS = 2200;
export const AGAIN_MS = 4000;
export const AGAIN_MOST_MS = 60_000;
export const LOOK_MS = 10_000;
export const VISIT_MS = 60_000;

/** Whether a source is asked, a schedule runs or a knight is at work for the Space. */
export const goesOn = (
	view: SpaceView | undefined,
	sources: SpaceData["sources"],
): boolean =>
	Object.values(sources).some(({ busy }) => busy) ||
	Object.values(view?.schedules ?? {}).some(
		(one) => one?.asked === "waiting" || one?.asked === "running",
	) ||
	Object.values(view?.runs ?? {}).some(
		({ state }) => state === "starting" || state === "running",
	);
