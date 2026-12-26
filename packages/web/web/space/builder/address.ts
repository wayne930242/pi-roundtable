import type {
	PlanTurn,
	TalkAsk,
	TalkTurn,
	TalkView,
} from "../../../src/api-types.ts";
import { ApiFailure } from "../../lib/api.ts";
import type { PocketServer } from "../../lib/pocket-server.ts";

/** The socket, URL and device use one key. On the wire, draft and space are mutually exclusive. */
export function address(key: string | null): Pick<TalkAsk, "space" | "draft"> {
	if (key === null) return {};
	return key.startsWith("new:") ? { draft: key.slice(4) } : { space: key };
}

/** Only a confirmed discard rules out both a temporary login failure and a move to a Space. */
export const discarded = (failure: unknown) =>
	failure instanceof ApiFailure &&
	failure.status === 404 &&
	(failure.body as { discarded?: boolean } | undefined)?.discarded === true;

/** A new Space takes its talk with it. The owner's new talk then reads empty, a knight's draft 404. */
export async function latest(
	server: PocketServer,
	path: string,
	key: string | null,
	turns: readonly TalkTurn[],
): Promise<TalkView | PlanTurn> {
	const last =
		key === null || key.startsWith("new:")
			? turns.findLast((turn) => turn.kind === "plan")
			: undefined;
	let view: TalkView | undefined;
	let missed: unknown;
	try {
		view = await server.ask<TalkView>(path);
	} catch (error) {
		if (
			!last ||
			!key ||
			discarded(error) ||
			!(error instanceof ApiFailure && error.status === 404)
		)
			throw error;
		missed = error;
	}
	if (last && !view?.turns.some((turn) => turn.id === last.id)) {
		try {
			const turn = await server.ask<TalkTurn>(`spaces/plans/${last.id}`);
			if (turn.kind === "plan" && turn.live) return turn;
		} catch (error) {
			if (!(error instanceof ApiFailure && error.status === 404)) throw error;
		}
	}
	if (!view) throw missed;
	return view;
}
