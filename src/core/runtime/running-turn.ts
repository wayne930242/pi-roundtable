import type { ClientPort } from "../domain/client.ts";
import type { TurnRequest } from "../domain/ports.ts";
import type { Speaker, Tier } from "../identity/speakers.ts";

/** What the runtime keeps about a conversation's running turn, for its tools to read. */
export interface RunningTurn {
	/** The channel the turn replies in, as `TurnRequest.channel` says; its surface formats the reply. */
	channel: TurnRequest["channel"];
	progress?: TurnRequest["progress"];
	tier: Tier;
	speaker: Speaker;
	provenance?: "handoff";
	helperHandoff?: true;
	privateReport?: boolean;
	handle?: TurnRequest["handle"];
	/** True for a message without a label, false for a turn nobody wrote here. */
	messageSource: boolean | { label: string };
	/** Where the turn's request came from, as `TurnRequest.origin` says. */
	origin?: string;
	/** What the client that started the turn can do, as `TurnRequest.client` says. */
	client?: ClientPort;
	/** Whether the turn loads no memory. */
	withheld: boolean;
}

/** A handoff never confirms a call, spends a late approval or counts as speech in this room. */
export function turnInput(request: TurnRequest): TurnRequest {
	if (request.provenance !== "handoff") return request;
	return {
		...request,
		byMessage: false,
		messageSource: false,
		confirmed: false,
	};
}

/** The record of a turn that starts: what its tools read while it runs. */
export function runningTurn(
	request: TurnRequest,
	tier: Tier,
	withheld: boolean,
): RunningTurn {
	return {
		channel: request.channel,
		progress: request.progress,
		tier,
		speaker: request.speaker,
		...(request.provenance ? { provenance: request.provenance } : {}),
		...(request.helperHandoff && { helperHandoff: true }),
		...(request.privateReport && { privateReport: true }),
		...(request.handle ? { handle: request.handle } : {}),
		messageSource: request.messageSource ?? request.byMessage === true,
		...(request.origin === undefined ? {} : { origin: request.origin }),
		...(request.client === undefined ? {} : { client: request.client }),
		withheld,
	};
}
