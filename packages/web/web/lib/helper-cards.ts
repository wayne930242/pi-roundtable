import type { RoomIntercom, RoomMessage } from "../../src/api-types.ts";

// A job's handle contains its persistent outbox row. A knight's name cannot contain '#'.
export const isJob = (card: RoomIntercom): boolean =>
	/^[a-z0-9-]+#\d+$/.test(card.peer.name);

// Page-only: never take an answer's text as the request, even at the edge of a history page.
const request = Symbol("request");
export function jobRequest(
	card: RoomIntercom & { [request]?: string },
	text: string,
): string {
	if (card.kind === "sent") return card.stateOnly ? "" : text;
	return card[request] ?? "";
}

/** One room at a time. Keep the position and key of the original request when its answer arrives. */
export function helperCards(
	messages: readonly RoomMessage[],
): readonly RoomMessage[] {
	const jobs = new Map<string, number>();
	const shown: RoomMessage[] = [];
	for (const message of messages) {
		const card = message.intercom;
		if (!card || !isJob(card)) {
			shown.push(message);
			continue;
		}
		const key = card.peer.name;
		const index = jobs.get(key);
		if (index === undefined) {
			jobs.set(key, shown.length);
			shown.push(card.kind === "sent" ? message : { ...message, text: "" });
			continue;
		}
		const before = shown[index];
		if (!before?.intercom || card.kind === "sent") continue;
		const intercom = {
			...card,
			[request]: jobRequest(before.intercom, before.text),
		};
		shown[index] = { ...before, intercom };
	}
	return shown;
}
