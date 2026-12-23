import { beforeEach, describe, expect, test } from "bun:test";
import type { AgentRuntime } from "../contract/runtime.ts";
import type { SurfacePort } from "../contract/surface.ts";
import type { OutboundReply, TurnResult } from "../domain/conversation.ts";
import type { TurnRequest } from "../domain/ports.ts";
import type { TurnEnding } from "../domain/turn.ts";
import { silentLogger } from "../kernel/log.ts";
import { useTestLocale } from "../testing/locale.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";
import { recordingLogger } from "../testing/recording-logger.ts";
import {
	type ConversationTurnInput,
	conversationTurns,
} from "./conversation-turns.ts";

beforeEach(useTestLocale);

const input: ConversationTurnInput = {
	channel: "fake:room",
	kind: "study",
	text: "hello",
	speaker: OWNER_SPEAKER,
};

/** Runs turns whose runtime does `during`, over a surface that posts with `send`. */
function setup(
	during: (request: TurnRequest) => TurnResult | Promise<TurnResult>,
	send: (reply: OutboundReply, channel: string) => Promise<void>,
	logger = silentLogger(),
) {
	const surfaces: Partial<SurfacePort> = {
		of: () => undefined,
		sendReply: (channel, reply) => send(reply, channel),
		startTyping: () => () => undefined,
		showStop: () => () => undefined,
		interim: () => undefined,
		progress: async () => undefined,
	};
	return conversationTurns({
		linked: () => undefined,
		// SAFETY: a turn reads only runTurn of the runtime.
		runtime: () =>
			({
				runTurn: async (request: TurnRequest) => during(request),
			}) as unknown as AgentRuntime,
		// SAFETY: the turns read only the members above.
		surfaces: surfaces as SurfacePort,
		events: {
			turnStarted: () => undefined,
			turnEnded: () => undefined,
			changed: () => undefined,
		},
		selection: () => ({ tools: [], groups: [] }),
		logger,
	});
}

/** The endings heard by a turn that answers `result` and posts with `send`. */
async function endingsOf(
	result: TurnResult,
	send: (reply: OutboundReply) => Promise<void>,
	more: Partial<ConversationTurnInput> = {},
): Promise<TurnEnding[]> {
	const heard: TurnEnding[] = [];
	const turns = setup((request) => {
		request.handle?.onEnd((ending) => void heard.push(ending));
		return result;
	}, send);
	await turns.run({ ...input, ...more });
	return heard;
}

const posts =
	(...ids: string[]) =>
	async (reply: OutboundReply) => {
		for (const id of ids) reply.posted?.(id);
	};

describe("how a turn ended", () => {
	test("an answer split into several messages ends with the last of them", async () => {
		expect(
			await endingsOf({ ok: true, text: "Hi" }, posts("m-1", "m-2", "m-3")),
		).toEqual([{ reply: "m-3" }]);
	});

	test("a turn with nothing to say, and one whose answer could not be posted, ended with no message", async () => {
		expect(
			await endingsOf({ ok: true, text: "" }, posts("m-1"), {
				unattended: true,
			}),
		).toEqual([{ reply: null }]);
		expect(
			await endingsOf({ ok: true, text: "Hi" }, async () => {
				throw new Error("cannot post");
			}),
		).toEqual([{ reply: null }]);
	});

	test("a failed and a stopped turn end with their notice", async () => {
		const failed = { ok: false, error: new Error("boom") } as const;
		expect(await endingsOf(failed, posts("m-1"))).toEqual([{ reply: "m-1" }]);
		expect(await endingsOf({ ...failed, stopped: true }, posts("m-2"))).toEqual(
			[{ reply: "m-2" }],
		);
	});

	test("a surface that does not say its messages, and a claim that posts its own reply, leave it unknown", async () => {
		expect(
			await endingsOf({ ok: true, text: "Hi" }, async () => undefined),
		).toEqual([{}]);
		expect(
			await endingsOf({ ok: true, text: "Hi" }, posts("m-1"), {
				reply: async () => undefined,
			}),
		).toEqual([{}]);
	});

	test("each of two turns at once hears its own end, and a listener added after the end hears it too", async () => {
		const both = Promise.withResolvers<void>();
		let running = 0;
		const heard: string[] = [];
		const handles: NonNullable<TurnRequest["handle"]>[] = [];
		const turns = setup(
			async (request) => {
				if (request.handle) handles.push(request.handle);
				request.handle?.onEnd(
					({ reply }) => void heard.push(`${request.channel} ${reply}`),
				);
				running += 1;
				if (running === 2) both.resolve();
				await both.promise;
				return { ok: true, text: "Hi" };
			},
			async (reply, channel) => reply.posted?.(`of ${channel}`),
		);
		await Promise.all([
			turns.run({ ...input, channel: "fake:a" }),
			turns.run({ ...input, channel: "fake:b" }),
		]);
		expect(heard.sort()).toEqual(["fake:a of fake:a", "fake:b of fake:b"]);
		const late: TurnEnding[] = [];
		handles[0]?.onEnd((ending) => void late.push(ending));
		expect(late).toEqual([{ reply: "of fake:a" }]);
	});

	test("a listener that fails neither breaks the turn nor keeps the others from hearing", async () => {
		const heard: TurnEnding[] = [];
		const turns = setup((request) => {
			request.handle?.onEnd(() => {
				throw new Error("broken");
			});
			request.handle?.onEnd((ending) => void heard.push(ending));
			return { ok: true, text: "Hi" };
		}, posts("m-1"));
		expect(await turns.run(input)).toEqual({ ok: true, text: "Hi" });
		expect(heard).toEqual([{ reply: "m-1" }]);
	});

	test("a listener that never settles holds the conversation for seconds only, and is warned of without a word of the turn", async () => {
		const { logger, lines } = recordingLogger();
		const warned = () => lines.filter(({ level }) => level === "warn");
		const late = Promise.withResolvers<void>();
		const heard: TurnEnding[] = [];
		const answer = { ok: true, text: "the secret words" } as const;
		const turns = setup(
			(request) => {
				request.handle?.onEnd(() => late.promise);
				request.handle?.onEnd((ending) => void heard.push(ending));
				return answer;
			},
			posts("m-1"),
			logger,
		);
		const held = Bun.sleep(8_000).then(() => "still held");
		expect(await Promise.race([turns.run(input), held])).toEqual(answer);
		expect(heard).toEqual([{ reply: "m-1" }]);
		expect(warned()).toHaveLength(1);
		expect(JSON.stringify(warned())).not.toContain("secret");
		// What becomes of it later is told too, and breaks nothing.
		late.reject(new Error("too late"));
		await Bun.sleep(0);
		expect(warned()).toHaveLength(2);
	}, 12_000);

	test("what started the turn is on its handle, and absent for a person's message", async () => {
		const causes: unknown[] = [];
		const turns = setup((request) => {
			causes.push(request.handle?.cause);
			return { ok: true, text: "Hi" };
		}, posts());
		const cause = { kind: "schedule", name: "Morning check" } as const;
		await turns.run({ ...input, unattended: true, cause });
		await turns.run(input);
		expect(causes).toEqual([cause, undefined]);
	});
});
