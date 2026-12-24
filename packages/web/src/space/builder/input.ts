import { read, requestId, versionOf } from "../input.ts";
import { LIMITS } from "../limits.ts";
import { badRequest, SpaceError } from "../refusal.ts";

/** What the requests to the Builder ask, their form checked and nothing else. */

export interface AskAct {
	requestId: string;
	text: string;
}
/** The Space it is about, before anything else of the request is judged; null for a new one. */
export async function askInput(
	request: Request,
): Promise<{ space: string | null; act(): AskAct }> {
	const body = await read(request, "requestId", "space", "text");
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
			return { requestId: requestId(body.requestId), text };
		},
	};
}

export async function onceInput(request: Request): Promise<string> {
	return requestId((await read(request, "requestId")).requestId);
}

export interface VersionAct {
	requestId: string;
	/** The version to use, and the one that was live on the page. */
	n: number;
	from: number;
}
export async function versionInput(
	request: Request,
	n: number,
): Promise<VersionAct> {
	const body = await read(request, "requestId", "from");
	return {
		requestId: requestId(body.requestId),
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
