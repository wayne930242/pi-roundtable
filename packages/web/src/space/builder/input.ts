import { PLAN_STATES, type PlanSeen } from "../api-types.ts";
import { read, requestId, versionOf } from "../input.ts";
import { LIMITS } from "../limits.ts";
import { badRequest, SpaceError } from "../refusal.ts";

/** What the requests to the Builder ask, their form checked and nothing else. */

export interface AskAct {
	requestId: string;
	text: string;
	/** The last plan on the page he spoke at. */
	saw: (PlanSeen & { plan: string }) | undefined;
}
/** The Space it is about, before anything else of the request is judged; null for a new one. */
export async function askInput(
	request: Request,
): Promise<{ space: string | null; act(): AskAct }> {
	const body = await read(request, "requestId", "space", "text", "saw");
	const { space = null, text } = body;
	if (space !== null && typeof space !== "string") throw badRequest();
	return {
		space,
		act() {
			if (
				typeof text !== "string" ||
				!text.trim() ||
				!text.isWellFormed() ||
				text.includes("\0")
			)
				throw badRequest();
			if ([...text].length > LIMITS.talk) throw new SpaceError("too_long");
			return {
				requestId: requestId(body.requestId),
				text,
				saw: sawOf(body.saw),
			};
		},
	};
}

function sawOf(value: unknown): AskAct["saw"] {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null) throw badRequest();
	const { plan, ...seen } = value as Record<string, unknown>;
	return { plan: requestId(plan), ...seenOf(seen) };
}
function seenOf({ state, mark, ...more }: Record<string, unknown>): PlanSeen {
	const known = PLAN_STATES.find((one) => one === state);
	if (
		!known ||
		(mark !== undefined && typeof mark !== "string") ||
		Object.keys(more).length
	)
		throw badRequest();
	return { state: known, ...(mark !== undefined && { mark }) };
}

/** A press on a plan, and what of the plan it was pressed on. */
export async function pressInput(
	request: Request,
): Promise<{ requestId: string; saw: PlanSeen }> {
	const { requestId: id, ...seen } = await read(
		request,
		"requestId",
		"state",
		"mark",
	);
	return { requestId: requestId(id), saw: seenOf(seen) };
}

export interface VersionAct {
	requestId: string;
	mark?: string;
	/** The version to use, and the one that was live on the page. */
	n: number;
	from: number;
}
export async function versionInput(
	request: Request,
	n: number,
): Promise<VersionAct> {
	const body = await read(request, "requestId", "from", "mark");
	if (body.mark !== undefined && typeof body.mark !== "string")
		throw badRequest();
	return {
		requestId: requestId(body.requestId),
		...(body.mark !== undefined && { mark: body.mark }),
		n,
		from: versionOf(body.from),
	};
}

/** Which talk is asked for, and before which of its rows. */
export function talkInput(url: string): {
	space: string | null;
	before?: string;
} {
	// pi-lens-ignore: unchecked-throwing-call -- the server builds request.url, always an absolute URL
	const params = new URL(url).searchParams;
	if ([...params.keys()].some((key) => key !== "space" && key !== "before"))
		throw badRequest();
	const before = params.get("before");
	return {
		space: params.get("space"),
		...(before !== null && { before: requestId(before) }),
	};
}
