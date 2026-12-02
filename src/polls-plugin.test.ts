import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { pollsPlugin } from "./core/builtin/polls.ts";
import type { BackgroundTurn, ChannelClaim } from "./core/contract/channels.ts";
import type { ChatSurface } from "./core/contract/surface.ts";
import type { ChannelKey, SessionContext } from "./core/domain/sessions.ts";
import { type Speaker, THE_SPEAKER } from "./core/identity/speakers.ts";
import type { PollTimer } from "./core/modules/polls/poll-service.ts";
import { PgPollStore } from "./core/modules/polls/poll-store.ts";
import type { RoundtablePlugin } from "./core/plugin-api/plugin.ts";
import { POLL_TARGET } from "./core/shared/poll-target.ts";
import { describeDb, migratedPool } from "./core/testing/database.ts";
import { fakeSurfacePolls } from "./core/testing/fake-polls.ts";
import {
	callRegisteredTool,
	registeredTools,
} from "./core/testing/run-tool.ts";
import type { TestPluginResult } from "./core/testing/test-plugin-types.ts";
import { testPlugin } from "./testing.ts";

const RUN = crypto.randomUUID().slice(0, 8);
const CHANNEL: ChannelKey = `pollchat:${RUN}`;
const OWNER: Speaker = {
	id: "owner",
	name: "Owner",
	tier: "owner",
	principalId: "owner",
};

let sql: SQL;
let host: TestPluginResult | undefined;
beforeAll(async () => {
	sql = await migratedPool(...PgPollStore.migrations());
});
afterEach(async () => {
	await host?.stop();
	host = undefined;
});
afterAll(async () => {
	if (!sql) return;
	await sql`DELETE FROM roundtable_polls WHERE channel_key LIKE ${`pollchat:${RUN}%`}`;
	await sql.close();
});

/** A timer that fires only when the test says the time has come. */
function manualTimer() {
	let clock = Date.now();
	const pending: { at: number; run: () => void; off: boolean }[] = [];
	const timer: PollTimer = (ms, run) => {
		const entry = { at: clock + ms, run, off: false };
		pending.push(entry);
		return () => {
			entry.off = true;
		};
	};
	return {
		now: () => new Date(clock),
		timer,
		advance(ms: number) {
			clock += ms;
			for (const entry of pending.filter((e) => !e.off && e.at <= clock)) {
				entry.off = true;
				entry.run();
			}
		},
	};
}

async function until(done: () => boolean): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (!done()) {
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(5);
	}
}

/** The polls plugin beside a claim of the test's chat, which answers background turns or not. */
function withChat(
	plugin: RoundtablePlugin,
	turns: BackgroundTurn[],
	background: boolean,
): RoundtablePlugin {
	const claim: ChannelClaim = {
		name: "test-chat",
		priority: 0,
		owns: (channel) => channel.startsWith("pollchat:"),
		admit: () => undefined,
		startFresh: async () => "test",
		...(background
			? {
					background: async (turn: BackgroundTurn) => {
						turns.push(turn);
						return { status: "ran" as const };
					},
				}
			: {}),
	};
	return {
		...plugin,
		setup: async (context) => ({
			...(await plugin.setup(context)),
			channels: [claim],
		}),
	};
}

async function boot(options: {
	background?: boolean;
	polls?: boolean;
	time?: ReturnType<typeof manualTimer>;
}) {
	const polls = fakeSurfacePolls();
	const turns: BackgroundTurn[] = [];
	const time = options.time ?? manualTimer();
	const surface: ChatSurface = {
		surface: "pollchat",
		label: "the test chat",
		...(options.polls === false ? {} : { polls }),
		start: async () => undefined,
		sendReply: async () => undefined,
	};
	host = await testPlugin(
		withChat(
			pollsPlugin({ timer: time.timer, now: time.now }),
			turns,
			options.background ?? true,
		),
		{ database: sql, surfaces: [surface] },
	);
	const tool = host.contribution.sessionTools?.find((t) => t.name === "polls");
	if (!tool) throw new Error("the polls plugin gives no session tool");
	const session = {
		kind: "test",
		homeChannel: CHANNEL,
		turnChannel: CHANNEL,
		compaction: { wrap: (factory) => factory },
		conversation: { visibility: "shared" },
		addressee: THE_SPEAKER,
		memory: "speaker",
		speaker: () => OWNER,
		runTask: async () => {
			throw new Error("no tasks");
		},
	} satisfies SessionContext;
	const registered = await registeredTools(tool.snapshot().factory(session));
	const call = async (name: string, args: Record<string, unknown>) => {
		const found = registered.find((t) => t.name === name);
		if (!found) throw new Error(`no ${name}`);
		return (await callRegisteredTool(found, args, false)).text;
	};
	return { polls, turns, time, call, registered };
}

describeDb("the polls plugin", () => {
	test("contributes the poll target and both tools at the member tier", async () => {
		const { registered } = await boot({});
		expect(registered.map((tool) => tool.name)).toEqual([
			"poll_create",
			"poll_end",
		]);
		expect(host?.contribution.backgroundTargets).toEqual([POLL_TARGET]);
		expect(host?.tiers.minTier("poll_create")).toBe("member");
		expect(host?.tiers.minTier("poll_end")).toBe("member");
	});

	test("poll_create posts and returns at once; at the deadline the router runs the starter's turn with the results", async () => {
		const { polls, turns, time, call } = await boot({});
		const answer = await call("poll_create", {
			question: "Ship on Friday?",
			answers: ["Yes", "No"],
			closes_in_minutes: 60,
		});
		expect(answer).toMatch(/^Poll #\d+ is open until /);
		expect(answer).toContain("do not wait for them in this turn");
		expect(polls.posted).toHaveLength(1);
		polls.vote(polls.posted[0]?.id ?? "", 0, { id: "u-9", name: "Yan" });
		expect(turns).toEqual([]);
		time.advance(60 * 60_000);
		await until(() => turns.length > 0);
		const [turn] = turns;
		expect(turn?.target).toBe("poll");
		expect(turn?.speaker).toEqual(OWNER);
		expect(turn?.text).toContain('"name": "Yan"');
		// A turn nobody wrote: the claim's background, never a message that could approve.
		expect(turn).not.toHaveProperty("report");
	});

	test("poll_end ends the poll before its deadline", async () => {
		const { polls, turns, call } = await boot({});
		await call("poll_create", {
			question: "Pizza?",
			answers: ["Yes", "No"],
			closes_in_minutes: 60,
		});
		const answer = await call("poll_end", {});
		expect(answer).toMatch(/^Ended poll #\d+\. The results come back/);
		await until(() => turns.length > 0);
		expect(polls.posted[0]?.ended).toBe(true);
		expect(turns[0]?.text).toContain("ended it early");
	});

	test("a surface without polls, and a claim that takes no background turns, refuse poll_create", async () => {
		const plain = await boot({ polls: false });
		expect(
			await plain.call("poll_create", {
				question: "Q?",
				answers: ["A", "B"],
				closes_in_minutes: 5,
			}),
		).toBe(
			"the test chat has no native polls, so a poll cannot be posted in this conversation.",
		);
		await host?.stop();
		const closed = await boot({ background: false });
		expect(
			await closed.call("poll_create", {
				question: "Q?",
				answers: ["A", "B"],
				closes_in_minutes: 5,
			}),
		).toBe(
			"A poll's results could not come back to this conversation: it takes no turns that nobody wrote.",
		);
		expect(closed.polls.posted).toEqual([]);
	});
});
