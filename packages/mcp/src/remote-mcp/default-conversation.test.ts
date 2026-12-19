import { expect, test } from "bun:test";
import {
	type AgentServer,
	HostStoppingError,
	type PendingConfirmation,
} from "pi-roundtable";
import { channelQueue } from "pi-roundtable/kit";
import { OWNER_SPEAKER } from "pi-roundtable/testing";
import { defaultConversation } from "./default-conversation.ts";

test("a relayed confirmation judges only the eligible principal's own personal calls", async () => {
	const held: PendingConfirmation = {
		selectionId: "remote",
		heldAt: new Date(),
		principalId: "foreign",
		calls: [
			{ tool: "send", action: "private", input: "{}", speakerOnly: true },
			{
				tool: "send",
				action: "own",
				input: '{"x":2}',
				speakerOnly: true,
				originalPrincipalId: OWNER_SPEAKER.principalId,
			},
		],
	};
	const seen: PendingConfirmation[] = [];
	const turns: (boolean | undefined)[] = [];
	const conversation = defaultConversation({
		queue: channelQueue(),
		toolTiers: { minTier: () => "owner", allows: (tier) => tier === "owner" },
		turns: {
			run: async (request) => {
				turns.push(request.confirmed);
				return { ok: true, text: "ok" };
			},
		},
		server: () =>
			({
				runtime: { heldActions: async () => held },
				approvals: {
					approves: async (pending: PendingConfirmation) => {
						seen.push(pending);
						return true;
					},
				},
			}) as unknown as AgentServer,
	});
	await conversation.answer("mcp:one", "ok", OWNER_SPEAKER);
	expect(turns).toEqual([true]);
	expect(seen[0]?.calls.map((c) => c.action)).toEqual(["own"]);
	expect(JSON.stringify(seen)).not.toContain("foreign");
});

test("a remote turn asked for while the host shuts down does not run, and fails instead of rejecting", async () => {
	const queue = channelQueue();
	const ran: string[] = [];
	const conversation = defaultConversation({
		queue,
		toolTiers: { minTier: () => "owner", allows: (tier) => tier === "owner" },
		turns: {
			run: async (request) => {
				// Relayed, not a direct chat message, but still eligible for late approvals.
				expect(request).toMatchObject({
					byMessage: true,
					messageSource: false,
				});
				ran.push("turn");
				return { ok: true, text: "answer" };
			},
		},
		server: () =>
			({
				runtime: { heldActions: async () => undefined },
				approvals: { approves: async () => false },
			}) as unknown as AgentServer,
	});
	expect(await conversation.answer("mcp:one", "hi", OWNER_SPEAKER)).toEqual({
		ok: true,
		text: "answer",
	});
	queue.close();
	const refused = await conversation.answer("mcp:one", "hi", OWNER_SPEAKER);
	expect(refused.ok).toBe(false);
	expect(!refused.ok && refused.error).toBeInstanceOf(HostStoppingError);
	expect(ran).toEqual(["turn"]);
});
