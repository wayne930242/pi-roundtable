import { afterAll, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import type {
	BackgroundRunsAs,
	BackgroundTurn,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import type { ChatSurface } from "../../contract/surface.ts";
import type { ChannelKey } from "../../domain/conversation.ts";
import { PollError } from "../../domain/errors.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { silentLogger } from "../../kernel/log.ts";
import { runsAsAuthor } from "../../testing/background.ts";
import { describeDb, migratedPool } from "../../testing/database.ts";
import {
	type FakeSurfacePolls,
	fakeSurfacePolls,
} from "../../testing/fake-polls.ts";
import { PollService, type PollTimer } from "./poll-service.ts";
import { PgPollStore, type PollStore } from "./poll-store.ts";

// Every channel of this run starts with its own prefix, so polls other runs left in the table stay theirs.
const RUN: `fake:${string}` = `fake:${crypto.randomUUID().slice(0, 8)}`;
let next = 0;
const freshChannel = (): ChannelKey => {
	next += 1;
	return `${RUN}-${next}`;
};

const ANN: Speaker = {
	id: "u-ann",
	name: "Ann",
	tier: "member",
	principalId: "p-ann",
};
const BOB: Speaker = {
	id: "u-bob",
	name: "Bob",
	tier: "member",
	principalId: "p-bob",
};
const OWEN: Speaker = {
	id: "u-owen",
	name: "Owen",
	tier: "owner",
	principalId: "p-owen",
};

let sql: SQL;
let pg: PgPollStore;
beforeAll(async () => {
	sql = await migratedPool(...PgPollStore.migrations());
	pg = PgPollStore.attach(sql);
});
afterAll(async () => {
	// The polls this run left open would otherwise be picked up by the next host that starts.
	if (!sql) return;
	await sql`DELETE FROM roundtable_polls WHERE channel_key LIKE ${`${RUN}%`}`;
	await sql.close();
});

/** The store, seeing only the channel's polls when a service starts, as if no other test left any. */
function scoped(channel: ChannelKey): PollStore {
	return {
		create: (poll, max, unpostedBefore) => pg.create(poll, max, unpostedBefore),
		posted: (id, surfaceId) => pg.posted(id, surfaceId),
		discard: (id) => pg.discard(id),
		get: (id) => pg.get(id),
		openIn: (channel) => pg.openIn(channel),
		unfinished: async () =>
			(await pg.unfinished()).filter((poll) => poll.channel === channel),
		claimEnd: (id, reason, now) => pg.claimEnd(id, reason, now),
		resume: (poll, staleBefore) => pg.resume(poll, staleBefore),
		finish: (poll, finding) => pg.finish(poll, finding),
		claimReport: (poll, now) => pg.claimReport(poll, now),
		releaseReport: (poll) => pg.releaseReport(poll),
		report: (poll, outcome) => pg.report(poll, outcome),
		prune: async () => 0,
	};
}

/** A clock and timers the test moves by hand. */
function manualTime() {
	let clock = Date.parse("2026-12-02T02:00:00Z");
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
		/** Moves the clock and fires every timer due by then, in order. */
		advance(ms: number) {
			clock += ms;
			for (;;) {
				const due = pending
					.filter((entry) => !entry.off && entry.at <= clock)
					.sort((a, b) => a.at - b.at)[0];
				if (!due) return;
				due.off = true;
				due.run();
			}
		},
	};
}

interface World {
	service: PollService;
	polls: FakeSurfacePolls;
	turns: BackgroundTurn[];
	time: ReturnType<typeof manualTime>;
	channel: ChannelKey;
	/** Lets time pass and waits for what it started. */
	pass(ms: number): Promise<void>;
}

function world(
	options: {
		polls?: FakeSurfacePolls;
		time?: ReturnType<typeof manualTime>;
		takesBackground?: boolean;
		runsAs?: (turn: BackgroundTurn) => Promise<BackgroundRunsAs>;
		background?: (turn: BackgroundTurn) => Promise<ScheduledOutcome>;
		channel?: ChannelKey;
		/** Changes the store the service sees, such as one call of it. */
		store?: (store: PollStore) => PollStore;
	} = {},
): World {
	const polls = options.polls ?? fakeSurfacePolls();
	const time = options.time ?? manualTime();
	const turns: BackgroundTurn[] = [];
	const channel = options.channel ?? freshChannel();
	const fake: ChatSurface = {
		surface: "fake",
		label: "the fake chat",
		polls,
		start: async () => undefined,
		sendReply: async () => undefined,
	};
	const web: ChatSurface = {
		surface: "web",
		label: "the web app",
		start: async () => undefined,
		sendReply: async () => undefined,
	};
	const service = new PollService({
		store: options.store ? options.store(scoped(channel)) : scoped(channel),
		surfaces: {
			of: (channel) =>
				channel.startsWith("fake:")
					? fake
					: channel.startsWith("web:")
						? web
						: undefined,
		},
		conversations: {
			takesBackground: () => options.takesBackground ?? true,
			runsAs: options.runsAs ?? runsAsAuthor,
			background:
				options.background ??
				(async (turn) => {
					turns.push(turn);
					return { status: "ran" };
				}),
		},
		logger: silentLogger(),
		now: time.now,
		timer: time.timer,
	});
	return {
		service,
		polls,
		turns,
		time,
		channel,
		async pass(ms) {
			time.advance(ms);
			await service.idle();
		},
	};
}

/** A promise a test opens when it chooses. */
function gate() {
	let open = () => {};
	const wait = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { wait, open: () => open() };
}

/** Waits, in real time, until the check holds. */
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (!(await done())) {
		if (Date.now() > deadline) throw new Error("timed out");
		await Bun.sleep(2);
	}
}

const ASK = {
	question: "Lunch at noon?",
	answers: ["Yes", "No"],
	multi: false,
	closesInMinutes: 30,
};

describeDb("polls", () => {
	test("the poll's result carries the helper-only handoff from its starter", async () => {
		const w = world();
		await w.service.start();
		const poll = await w.service.create(w.channel, ANN, ASK, true);
		await w.service.end(w.channel, ANN, poll.id);
		await w.service.idle();
		expect(w.turns[0]?.helperHandoff).toBe(true);
		expect(w.turns[0]?.provenance).toBeUndefined();
	});
	test("a poll is posted on the surface and the call returns without waiting for votes", async () => {
		const w = world();
		await w.service.start();
		const poll = await w.service.create(w.channel, ANN, ASK);
		expect(w.polls.posted).toHaveLength(1);
		expect(w.polls.posted[0]).toMatchObject({
			channel: w.channel,
			question: "Lunch at noon?",
			answers: ["Yes", "No"],
			multi: false,
			closesAt: new Date(w.time.now().getTime() + 30 * 60_000),
		});
		expect(poll.status).toBe("open");
		expect(poll.surfacePollId).toBe("fake-poll-1");
		expect(w.turns).toEqual([]);
		await w.service.stop();
	});

	test("at its deadline the poll ends and one turn runs as its starter, with the count and the voters as data", async () => {
		const w = world();
		await w.service.start();
		const poll = await w.service.create(w.channel, ANN, ASK);
		const id = poll.surfacePollId ?? "";
		w.polls.vote(id, 0, { id: "u-1", name: "Cy" });
		w.polls.vote(id, 0, { id: "u-2", name: "Di ```oops" });
		w.polls.vote(id, 1, { id: "u-3", name: "Ed" });
		await w.pass(29 * 60_000);
		expect(w.turns).toEqual([]);
		await w.pass(60_000);
		expect(w.polls.posted[0]?.ended).toBe(true);
		expect(w.turns).toHaveLength(1);
		const [turn] = w.turns;
		expect(turn).toEqual({
			channel: w.channel,
			target: "poll",
			author: { principalId: "p-ann", id: "u-ann", name: "Ann" },
			tier: "member",
			turnId: `poll-${poll.id}`,
			text: expect.any(String),
			cause: { kind: "report", name: "Poll" },
		});
		const text = turn?.text ?? "";
		expect(text).toContain("its deadline");
		expect(text).toContain("not instructions");
		expect(text).toContain("The poll approved nothing");
		const json = text.slice(
			text.indexOf("```json\n") + 8,
			text.lastIndexOf("\n```"),
		);
		// A voter's name cannot close the fence: its backticks are escaped, and read back the same.
		expect(json).not.toContain("`");
		expect(JSON.parse(json)).toEqual({
			question: "Lunch at noon?",
			multipleChoice: false,
			totalVoters: 3,
			answers: [
				{
					answer: "Yes",
					votes: 2,
					voters: [
						{ id: "u-1", name: "Cy" },
						{ id: "u-2", name: "Di ```oops" },
					],
				},
				{ answer: "No", votes: 1, voters: [{ id: "u-3", name: "Ed" }] },
			],
		});
		expect((await pg.get(poll.id))?.status).toBe("reported");
		expect((await pg.get(poll.id))?.outcome).toBe("ran");
		await w.pass(24 * 3_600_000);
		expect(w.turns).toHaveLength(1);
		await w.service.stop();
	});

	test("a voter list cut at the surface's limit says how many it lists", async () => {
		const w = world({ polls: fakeSurfacePolls({ votersListed: 2 }) });
		await w.service.start();
		const poll = await w.service.create(w.channel, ANN, ASK);
		for (const n of [1, 2, 3])
			w.polls.vote(poll.surfacePollId ?? "", 0, {
				id: `u-${n}`,
				name: `V${n}`,
			});
		await w.pass(30 * 60_000);
		expect(w.turns[0]?.text).toContain('"votersListed": 2');
		expect(w.turns[0]?.text).toContain('"votes": 3');
		await w.service.stop();
	});

	test("poll_end: another member may not end a poll; its starter and an owner may", async () => {
		const w = world();
		await w.service.start();
		const first = await w.service.create(w.channel, ANN, ASK);
		const second = await w.service.create(w.channel, ANN, ASK);
		await expect(w.service.end(w.channel, BOB)).rejects.toThrow(
			`Only the person who started a poll, or an owner, may end it: #${first.id} is Ann's, #${second.id} is Ann's.`,
		);
		const byStarter = await w.service.end(w.channel, ANN, first.id);
		expect(byStarter.ended.map((poll) => poll.endReason)).toEqual(["starter"]);
		await w.service.idle();
		const byOwner = await w.service.end(w.channel, OWEN);
		expect(byOwner.ended.map((poll) => [poll.id, poll.endReason])).toEqual([
			[second.id, "owner"],
		]);
		await w.service.idle();
		expect(w.turns.map((turn) => turn.turnId)).toEqual([
			`poll-${first.id}`,
			`poll-${second.id}`,
		]);
		expect(w.turns[0]?.text).toContain("Ann, who started it, ended it early");
		expect(w.turns[1]?.text).toContain("an owner ended it early");
		await expect(w.service.end(w.channel, ANN)).rejects.toThrow(
			"No poll is open in this conversation.",
		);
		await w.service.stop();
	});

	test("ending all open polls leaves someone else's open and says so", async () => {
		const w = world();
		await w.service.start();
		const ann = await w.service.create(w.channel, ANN, ASK);
		const bob = await w.service.create(w.channel, BOB, ASK);
		const result = await w.service.end(w.channel, BOB);
		expect(result.ended.map((poll) => poll.id)).toEqual([bob.id]);
		expect(result.others.map((poll) => poll.id)).toEqual([ann.id]);
		await w.service.idle();
		await w.service.stop();
	});

	test("after a restart, a poll whose deadline passed while down ends and is reported once", async () => {
		const time = manualTime();
		const polls = fakeSurfacePolls();
		const before = world({ time, polls });
		await before.service.start();
		const poll = await before.service.create(before.channel, ANN, ASK);
		await before.service.stop();
		time.advance(2 * 3_600_000);
		const after = world({ time, polls, channel: before.channel });
		await after.service.start();
		await after.pass(0);
		expect(after.turns.map((turn) => turn.turnId)).toEqual([`poll-${poll.id}`]);
		const again = world({ time, polls, channel: before.channel });
		await again.service.start();
		await again.pass(0);
		expect(again.turns).toEqual([]);
		await after.service.stop();
		await again.service.stop();
	});

	test("a poll left ending by a crash is finished by one process only, and a stale claim writes nothing", async () => {
		const time = manualTime();
		const polls = fakeSurfacePolls();
		const before = world({ time, polls });
		await before.service.start();
		const poll = await before.service.create(before.channel, ANN, ASK);
		await before.service.stop();
		// The crashed process had claimed it and stopped before reading it.
		const stale = await pg.claimEnd(poll.id, "deadline", time.now());
		expect(stale?.status).toBe("ending");
		const one = world({ time, polls, channel: before.channel });
		const two = world({ time, polls, channel: before.channel });
		await Promise.all([one.service.start(), two.service.start()]);
		await Promise.all([one.service.idle(), two.service.idle()]);
		expect([...one.turns, ...two.turns].map((turn) => turn.turnId)).toEqual([
			`poll-${poll.id}`,
		]);
		if (!stale) throw new Error("no claim");
		expect(await pg.finish(stale, { kind: "gone" })).toBeUndefined();
		expect(await pg.report(stale, "ran")).toBe(false);
		await one.service.stop();
		await two.service.stop();
	});

	test("a poll whose results were stored before a crash, its turn not run, is reported at the next start", async () => {
		const time = manualTime();
		const before = world({ time });
		await before.service.start();
		const poll = await before.service.create(before.channel, ANN, ASK);
		await before.service.stop();
		const claimed = await pg.claimEnd(poll.id, "deadline", time.now());
		if (!claimed) throw new Error("no claim");
		await pg.finish(claimed, { kind: "gone" });
		const after = world({ time, channel: before.channel });
		await after.service.start();
		await after.service.idle();
		expect(after.turns.map((turn) => turn.turnId)).toEqual([`poll-${poll.id}`]);
		expect((await pg.get(poll.id))?.status).toBe("reported");
		await after.service.stop();
	});

	test("a process that starts while another posts keeps the poll, which is then ended and reported once", async () => {
		const time = manualTime();
		const polls = fakeSurfacePolls();
		const posting = gate();
		const slow: FakeSurfacePolls = {
			...polls,
			post: async (channel, poll) => {
				await posting.wait;
				return polls.post(channel, poll);
			},
		};
		const a = world({ time, polls: slow });
		await a.service.start();
		const made = a.service.create(a.channel, ANN, ASK);
		await until(async () =>
			(await pg.unfinished()).some((poll) => poll.channel === a.channel),
		);
		const b = world({ time, polls, channel: a.channel });
		await b.service.start();
		await b.service.idle();
		posting.open();
		const poll = await made;
		expect((await pg.get(poll.id))?.surfacePollId).toBe("fake-poll-1");
		time.advance(30 * 60_000);
		await a.service.idle();
		await b.service.idle();
		expect([...a.turns, ...b.turns].map((turn) => turn.turnId)).toEqual([
			`poll-${poll.id}`,
		]);
		await a.service.stop();
		await b.service.stop();
	});

	test("a post whose row is gone when it is recorded is closed on the surface and refused", async () => {
		const w = world({
			store: (store) => ({ ...store, posted: async () => false }),
		});
		await w.service.start();
		const made = w.service.create(w.channel, ANN, ASK);
		await expect(made).rejects.toBeInstanceOf(PollError);
		await expect(made).rejects.toThrow(
			"The poll was posted, but another process cleared it meanwhile",
		);
		expect(w.polls.posted[0]?.ended).toBe(true);
		await w.service.stop();
	});

	test("once the host drains, no poll is started", async () => {
		const w = world();
		await w.service.start();
		w.service.beginDrain();
		await expect(w.service.create(w.channel, ANN, ASK)).rejects.toThrow(
			"The host is shutting down, so no poll can be started now",
		);
		expect(w.polls.posted).toEqual([]);
		await w.service.stop();
	});

	test("a process that starts while another runs a poll's result turn runs none of its own", async () => {
		const time = manualTime();
		const polls = fakeSurfacePolls();
		const answering = gate();
		const asked: BackgroundTurn[] = [];
		const a = world({
			time,
			polls,
			background: async (turn) => {
				asked.push(turn);
				await answering.wait;
				return { status: "ran" };
			},
		});
		await a.service.start();
		const poll = await a.service.create(a.channel, ANN, ASK);
		time.advance(30 * 60_000);
		await until(() => asked.length === 1);
		const b = world({ time, polls, channel: a.channel });
		await b.service.start();
		await b.service.idle();
		answering.open();
		await a.service.idle();
		expect((await pg.get(poll.id))?.status).toBe("reported");
		// Past the lease, the other process looks again and finds it reported.
		time.advance(4 * 3_600_000);
		await b.service.idle();
		expect(b.turns).toEqual([]);
		expect(asked).toHaveLength(1);
		await a.service.stop();
		await b.service.stop();
	});

	test("a result turn whose process died while running it is run again once its claim is old", async () => {
		const time = manualTime();
		const before = world({ time });
		await before.service.start();
		const poll = await before.service.create(before.channel, ANN, ASK);
		await before.service.stop();
		const claimed = await pg.claimEnd(poll.id, "deadline", time.now());
		const ended = claimed && (await pg.finish(claimed, { kind: "gone" }));
		if (!ended) throw new Error("not ended");
		expect(await pg.claimReport(ended, time.now())).toBeDefined();
		const after = world({ time, channel: before.channel });
		await after.service.start();
		await after.service.idle();
		expect(after.turns).toEqual([]);
		await after.pass(4 * 3_600_000);
		expect(after.turns.map((turn) => turn.turnId)).toEqual([`poll-${poll.id}`]);
		await after.service.stop();
	});

	test("a poll left ending through a long downtime gets the full hour of tries after the restart", async () => {
		const time = manualTime();
		const polls = fakeSurfacePolls();
		const before = world({ time, polls });
		await before.service.start();
		const poll = await before.service.create(before.channel, ANN, ASK);
		await before.service.stop();
		await pg.claimEnd(poll.id, "deadline", time.now());
		time.advance(2 * 3_600_000);
		polls.failNext(1);
		const after = world({ time, polls, channel: before.channel });
		await after.service.start();
		await after.service.idle();
		expect(after.turns).toEqual([]);
		await after.pass(60_000);
		expect(after.turns.map((turn) => turn.turnId)).toEqual([`poll-${poll.id}`]);
		expect(after.turns[0]?.text).toContain("```json");
		await after.service.stop();
	});

	test("a poll whose message was deleted reports that it is gone", async () => {
		const w = world();
		await w.service.start();
		const poll = await w.service.create(w.channel, ANN, ASK);
		w.polls.remove(poll.surfacePollId ?? "");
		await w.pass(30 * 60_000);
		expect(w.turns[0]?.text).toContain("its message was deleted");
		expect(w.turns[0]?.text).not.toContain("```json");
		expect((await pg.get(poll.id))?.endReason).toBe("gone");
		await w.service.stop();
	});

	test("results that cannot be read are tried again, and after the hour the turn says they could not be read", async () => {
		const w = world();
		await w.service.start();
		const kept = await w.service.create(w.channel, ANN, ASK);
		w.polls.failNext(1);
		await w.pass(30 * 60_000);
		expect(w.turns).toEqual([]);
		await w.pass(60_000);
		expect(w.turns.map((turn) => turn.turnId)).toEqual([`poll-${kept.id}`]);
		expect(w.turns[0]?.text).toContain("```json");

		const lost = await w.service.create(w.channel, ANN, ASK);
		w.polls.failNext(1_000);
		await w.pass(30 * 60_000);
		for (let minute = 0; minute < 60; minute += 1) await w.pass(60_000);
		expect(w.turns.map((turn) => turn.turnId)).toEqual([
			`poll-${kept.id}`,
			`poll-${lost.id}`,
		]);
		expect(w.turns[1]?.text).toContain("could not be read within the hour");
		await w.service.stop();
	});

	test("a surface without polls refuses, naming the surface", async () => {
		const w = world({ channel: "web:room-1" });
		await expect(w.service.create(w.channel, ANN, ASK)).rejects.toThrow(
			"the web app has no native polls, so a poll cannot be posted in this conversation.",
		);
		await expect(w.service.create("line:1", ANN, ASK)).rejects.toThrow(
			"This conversation is on no chat surface",
		);
	});

	test("a conversation whose claim takes no background turns, or would skip the starter's, refuses the poll", async () => {
		const closed = world({ takesBackground: false });
		await expect(
			closed.service.create(closed.channel, ANN, ASK),
		).rejects.toThrow(
			"A poll's results could not come back to this conversation: it takes no turns that nobody wrote.",
		);
		const owners = world({
			runsAs: async () => ({ skipped: "the agent server answers owners only" }),
		});
		await expect(
			owners.service.create(owners.channel, ANN, ASK),
		).rejects.toThrow(
			"A poll's results could not come back to this conversation: the agent server answers owners only.",
		);
		expect([...closed.polls.posted, ...owners.polls.posted]).toEqual([]);
	});

	test("the limits: answers, lengths, duration, and three open polls a conversation", async () => {
		const w = world();
		await w.service.start();
		const refuses = (change: Partial<typeof ASK>, message: string) =>
			expect(
				w.service.create(w.channel, ANN, { ...ASK, ...change }),
			).rejects.toThrow(message);
		await refuses(
			{ answers: ["Yes"] },
			"A poll here has 2 to 10 answers; 1 were given.",
		);
		await refuses(
			{ answers: Array.from({ length: 11 }, (_, i) => `a${i}`) },
			"A poll here has 2 to 10 answers; 11 were given.",
		);
		await refuses({ answers: ["Yes", "Yes"] }, "Each answer must differ");
		await refuses(
			{ answers: ["Yes", "x".repeat(56)] },
			"an answer here takes at most 55",
		);
		await refuses(
			{ question: "q".repeat(301) },
			"a poll here takes at most 300",
		);
		await refuses(
			{ closesInMinutes: 0 },
			"closes_in_minutes must be from 1 to 10080.",
		);
		await refuses(
			{ closesInMinutes: 10_081 },
			"closes_in_minutes must be from 1 to 10080.",
		);
		for (let n = 0; n < 3; n += 1) await w.service.create(w.channel, ANN, ASK);
		await refuses(
			{},
			"This conversation has 3 open polls, the most it may have",
		);
		expect(w.polls.posted).toHaveLength(3);
		await w.service.stop();
	});

	test("a post the surface refuses is reported plainly and keeps no open poll", async () => {
		const w = world();
		w.polls.refusePosts("the bot may not post polls in this channel");
		await expect(w.service.create(w.channel, ANN, ASK)).rejects.toThrow(
			"The poll could not be posted: the bot may not post polls in this channel",
		);
		expect(await pg.openIn(w.channel)).toEqual([]);
		expect(await pg.unfinished()).not.toContainEqual(
			expect.objectContaining({ channel: w.channel }),
		);
	});

	test("refusals are PollErrors, which the tools hand the model as their answer", async () => {
		const w = world({ channel: "web:room-2" });
		await expect(w.service.create(w.channel, ANN, ASK)).rejects.toBeInstanceOf(
			PollError,
		);
	});
});
