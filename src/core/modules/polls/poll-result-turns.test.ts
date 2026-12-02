import { describe, expect, test } from "bun:test";
import type { BackgroundTurn } from "../../contract/channels.ts";
import type { ConversationRecord } from "../../conversations/conversation-registry.ts";
import type { ChannelKey } from "../../domain/sessions.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ConversationTurnInput } from "../../routing/conversation-turns.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { POLL_TARGET } from "../../shared/poll-target.ts";
import { pollResultTurns } from "./poll-result-turns.ts";

const DM: ChannelKey = "discord:dm-1";
const THREAD: ChannelKey = "discord:thread-1";
const STARTER: Speaker = {
	id: "discord:111",
	name: "Ann",
	tier: "member",
	principalId: "p-ann",
};

const record = (
	key: ChannelKey,
	visibility: "private" | "shared",
	principalId?: string,
): ConversationRecord => ({
	key,
	kind: "assistant",
	visibility,
	...(principalId ? { principalId } : {}),
	surface: "discord",
	createdAt: new Date(0),
	lastActiveAt: new Date(0),
});

function setup(
	records: ConversationRecord[] = [record(DM, "private", "p-ann")],
) {
	const ran: ConversationTurnInput[] = [];
	const answers = pollResultTurns({
		turns: {
			run: async (input) => {
				ran.push(input);
				return { ok: true, text: "done" };
			},
		},
		conversations: () => ({
			get: async (key) => records.find((r) => r.key === key),
		}),
		answer: (channel) =>
			channel === DM
				? {
						kind: "assistant",
						selection: { id: "assistant:dm", tools: ["bash"], groups: [] },
						origin: "dm-origin",
					}
				: channel === THREAD
					? {
							kind: "assistant",
							selection: { id: "assistant:thread", tools: [], groups: [] },
						}
					: undefined,
	});
	return { ran, answers };
}

const pollTurn = (overrides: Partial<BackgroundTurn> = {}): BackgroundTurn => ({
	channel: DM,
	target: POLL_TARGET.name,
	author: { principalId: "p-ann", id: "discord:111", name: "Ann" },
	tier: "member",
	turnId: "poll-1",
	text: "The poll ended.",
	speaker: STARTER,
	...overrides,
});

describe("pollResultTurns", () => {
	test("runs a poll's results as its starter with the conversation's selection, never as a message", async () => {
		const { ran, answers } = setup();
		expect(await answers.background(pollTurn())).toEqual({ status: "ran" });
		expect(ran).toHaveLength(1);
		const [input] = ran;
		expect(input).toMatchObject({
			channel: DM,
			kind: "assistant",
			text: "The poll ended.",
			speaker: STARTER,
			selection: { id: "assistant:dm", tools: ["bash"], groups: [] },
			origin: "dm-origin",
			unattended: true,
		});
		expect(input).not.toHaveProperty("byMessage");
		expect(input).not.toHaveProperty("confirmed");
		expect(input).not.toHaveProperty("interactive");
	});

	test("skips every target but a poll's", async () => {
		const { ran, answers } = setup();
		const turn = pollTurn({ target: PERSONAL_TARGET.name });
		const outcome = await answers.background(turn);
		expect(outcome.status).toBe("skipped");
		expect(answers.backgroundRefusal({ ...turn, speaker: STARTER })).toContain(
			POLL_TARGET.name,
		);
		expect(ran).toHaveLength(0);
	});

	test("skips a turn the router did not run as the poll's starter", async () => {
		const { ran, answers } = setup();
		const { speaker: _, ...unchecked } = pollTurn();
		expect((await answers.background(unchecked)).status).toBe("skipped");
		const other: Speaker = { ...STARTER, principalId: "p-bob" };
		const turn = pollTurn({ speaker: other });
		expect((await answers.background(turn)).status).toBe("skipped");
		expect(
			answers.backgroundRefusal({ ...turn, speaker: other }),
		).toBeDefined();
		expect(ran).toHaveLength(0);
	});

	test("skips a conversation that is now someone else's, or gone", async () => {
		const { ran, answers } = setup([record(DM, "private", "p-bob")]);
		expect(await answers.background(pollTurn())).toMatchObject({
			status: "skipped",
		});
		expect(
			(await answers.background(pollTurn({ channel: THREAD }))).status,
		).toBe("skipped");
		expect(ran).toHaveLength(0);
	});

	test("skips a conversation the claim gives no answer for", async () => {
		const { ran, answers } = setup([record("discord:x", "shared")]);
		const turn = pollTurn({ channel: "discord:x" });
		expect((await answers.background(turn)).status).toBe("skipped");
		expect(
			answers.backgroundRefusal({ ...turn, speaker: STARTER }),
		).toBeDefined();
		expect(ran).toHaveLength(0);
	});

	test("answers a shared conversation as the starter", async () => {
		const { ran, answers } = setup([record(THREAD, "shared")]);
		expect(await answers.background(pollTurn({ channel: THREAD }))).toEqual({
			status: "ran",
		});
		expect(ran[0]?.selection?.id).toBe("assistant:thread");
		expect(ran[0]).not.toHaveProperty("origin");
	});

	test("reports a failed turn as failed", async () => {
		const answers = pollResultTurns({
			turns: {
				run: async () => ({ ok: false, error: new Error("boom") }),
			},
			conversations: () => ({
				get: async () => record(DM, "private", "p-ann"),
			}),
			answer: () => ({
				kind: "assistant",
				selection: { id: "s", tools: [], groups: [] },
			}),
		});
		expect((await answers.background(pollTurn())).status).toBe("failed");
	});

	test("fails closed on a host that records no conversations", async () => {
		const answers = pollResultTurns({
			turns: { run: async () => ({ ok: true, text: "" }) },
			conversations: () => undefined,
			answer: () => ({
				kind: "assistant",
				selection: { id: "s", tools: [], groups: [] },
			}),
		});
		expect((await answers.background(pollTurn())).status).toBe("skipped");
	});
});
