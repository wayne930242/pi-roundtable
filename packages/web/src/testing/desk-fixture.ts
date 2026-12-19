import type { ChannelKey, PromptScope } from "pi-roundtable";
import { silentLogger } from "pi-roundtable/testing";
import type { ClosedCard, ServerFrame } from "../api-types.ts";
import { type Answerer, OwnerDesk } from "../app/desk.ts";

export const ROOM = "app:agent.guide" as ChannelKey;
export const ADA: Answerer = {
	principalId: "ada",
	tier: "owner",
	speakerId: "token:web-console",
	name: "Ada",
};
export const BEA: Answerer = { ...ADA, principalId: "bea", name: "Bea" };
export const SCOPE: PromptScope = {
	principalId: "ada",
	speakerId: "token:web-console",
	tier: "owner",
	escalate: "owners",
};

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
