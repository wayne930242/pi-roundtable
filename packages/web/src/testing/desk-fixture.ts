import type { ChannelKey } from "pi-roundtable";
import { silentLogger } from "pi-roundtable/testing";
import type { ClosedCard, ServerFrame } from "../api-types.ts";
import { OwnerDesk } from "../app/desk.ts";

export const ROOM = "app:agent.guide" as ChannelKey;

export function desk(options: { graceMs?: number; ttlMs?: number } = {}) {
	const frames: ServerFrame[] = [];
	const resumed: string[] = [];
	const kept: ClosedCard[] = [];
	const instance = new OwnerDesk({
		broadcast: (frame) => frames.push(frame),
		closed: (card) => {
			kept.push(card);
		},
		graceMs: options.graceMs ?? 10_000,
		...(options.ttlMs ? { ttlMs: options.ttlMs } : {}),
		resume: (_room, by, text) => {
			resumed.push(`${by.name}: ${text}`);
		},
		namesOf: async (ids) => ids.map((id) => id.toUpperCase()),
		logger: silentLogger(),
	});
	const promptId = () => {
		const shown = frames.find((f) => f.type === "prompt");
		if (shown?.type !== "prompt") throw new Error("no card was shown");
		return shown.prompt.id;
	};
	return { instance, frames, resumed, promptId, kept };
}

export const tick = () => Bun.sleep(5);
