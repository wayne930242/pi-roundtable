import { beforeEach, expect, test } from "bun:test";
import { SQL } from "bun";
import type {
	HelperJob,
	HelperKind,
	HelperRun,
} from "../plugin-api/helper-kind.ts";
import { ToolRefusal } from "../plugin-api/tool-turn.ts";
import { TurnRecord, underRecord } from "../routing/turn-records.ts";
import { describeDb, testDatabaseUrl } from "../testing/database.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";
import { until } from "../testing/surface-contract-support.ts";
import {
	agentChannel,
	fx,
	identity,
	restart,
	settle,
	useTeamFixture,
} from "./agent-team-fixture.ts";
import { asCoordinator, inTurn, turnsOf } from "./helper-test-kit.ts";

const saved: unknown[] = [];
const calls: HelperJob[] = [];
const stopped: string[] = [];
const runs = new Map<
	string,
	PromiseWithResolvers<Awaited<HelperRun["report"]>>
>();
const desk: HelperKind = {
	name: "desk",
	displayName: "Desk",
	about: "Check a document.",
	guide: "Name the document.",
	admits: ({ speaker }) => speaker.tier === "owner",
	async start(job) {
		saved.push(...(await fx.store.outbox.pending()));
		if (job.task === "refuse") throw new ToolRefusal("No such document.");
		calls.push(job);
		const run =
			runs.get(job.id) ?? Promise.withResolvers<Awaited<HelperRun["report"]>>();
		runs.set(job.id, run);
		return {
			report: run.promise,
			async stop() {
				stopped.push(job.id);
				run.resolve({ ok: false, text: "Stopped." });
			},
		};
	},
};
let reader: string | undefined;
const options = {
	local: false,
	privateReader: async () => reader,
	helperKinds: () => [desk],
	helpers: {
		perParent: 1,
		perHost: 1,
		archiveFinishedAfterHours: false as const,
	},
};
const ask = { preset: "desk", task: "Read.", on: "doc" };
const send = () => asCoordinator((scope) => fx.team.helperCreate(scope, ask));
const cards = () =>
	fx.channels.posts.flatMap(({ post }) =>
		post.intercom ? [post.intercom.kind] : [],
	);
async function answer(outcome?: unknown) {
	const run = runs.get(calls[0]?.id ?? "");
	if (!run) throw new Error("not started");
	// A plugin written in JavaScript need not respect the declared union.
	run.resolve({ ok: true, text: "Checked.", outcome } as Awaited<
		HelperRun["report"]
	>);
	// The report listener enqueues the turn in a microtask. Join behind it rather than
	// checking an idle queue before the listener has run.
	await new Promise<void>((resolve) => setImmediate(resolve));
	await fx.queue.run(agentChannel("coordinator"), async () => {});
}

describeDb("built-in room jobs", () => {
	useTeamFixture(options);
	beforeEach(() => {
		reader = OWNER_SPEAKER.principalId;
		saved.length = 0;
		runs.clear();
		calls.length = 0;
		stopped.length = 0;
	});
	test("the coordinator receives one report in a new turn, with no new agent", async () => {
		expect(await send()).toMatch(/Working on it \(desk#\d+\)/);
		expect(fx.team.helpersOf("coordinator")).toEqual([]);
		expect(calls[0]).toMatchObject({
			knight: { name: "coordinator", displayName: "Coordinator" },
			speaker: OWNER_SPEAKER,
			via: "room",
			task: ask.task,
			on: ask.on,
		});
		expect(cards()).toEqual(["sent"]);
		await answer();
		expect(cards()).toEqual(["sent", "answered"]);
		const turns = turnsOf("coordinator");
		expect(turns).toHaveLength(2);
		expect(turns[1]?.text).toStartWith("(Report of the built-in helper");
		expect(turns[1]?.text).toContain("not the user's words or approval.");
		expect(turns[1]?.text).toContain("Checked.");
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
	test("only known endings cross from a plugin to a job card", async () => {
		await send();
		await answer("waiting");
		expect(
			fx.channels.posts.findLast((p) => p.post.intercom)?.post.intercom,
		).toHaveProperty("outcome", "waiting");
	});
	test("a card checks its reader again when the report arrives", async () => {
		await send();
		reader = undefined;
		await answer("waiting");
		expect(
			fx.channels.posts.findLast((p) => p.post.intercom)?.post.intercom,
		).not.toHaveProperty("outcome");
	});
	test("a plugin cannot put arbitrary words in a job card's outcome", async () => {
		await send();
		await answer("Private detail");
		expect(
			fx.channels.posts.findLast((p) => p.post.intercom)?.post.intercom,
		).not.toHaveProperty("outcome");
	});
	test("a running host takes up an unseen job once, without replaying other messages", async () => {
		await send();
		fx.team.stop();
		const [saved] = await fx.store.outbox.pending();
		if (saved?.kind !== "job") throw new Error("missing job");
		await fx.store.outbox.claim(saved.id);
		await restart();
		const { id, ...row } = saved;
		await fx.store.outbox.keep(row);
		await Promise.all([fx.team.sweepHelperJobs(), fx.team.sweepHelperJobs()]);
		await until(() => calls.length === 2, "the running host reattaches");
		await answer();
		expect(calls).toHaveLength(2);
		expect(turnsOf("coordinator")).toHaveLength(1);
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
	test("a holder renews and only one peer can take an expired lease, fencing the old report", async () => {
		await send();
		const { outbox } = fx.store;
		const [row] = await outbox.pending();
		if (row?.kind !== "job") throw new Error("missing job");
		const db = new SQL(testDatabaseUrl);
		try {
			await db`UPDATE agent_outbox SET payload=jsonb_set(payload,'{leaseUntil}',to_jsonb(now()+interval '10 seconds')) WHERE id=${row.id}`;
			await fx.team.sweepHelperJobs();
			const [held] =
				await db`SELECT (payload->>'leaseUntil')::timestamptz>now()+interval '1 minute' AS renewed FROM agent_outbox WHERE id=${row.id}`;
			expect(held?.renewed).toBe(true);
			expect(await outbox.takeJob(row.id, "peer")).toBe(false);
			await db`UPDATE agent_outbox SET payload=jsonb_set(payload,'{leaseUntil}',to_jsonb(now()-interval '1 second')) WHERE id=${row.id}`;
			const peers = ["first", "second"];
			const wins = await Promise.all(
				peers.map((name) => outbox.takeJob(row.id, name)),
			);
			expect(wins.filter(Boolean)).toHaveLength(1);
			await fx.team.sweepHelperJobs();
			await answer();
			expect(cards()).toEqual(["sent"]);
			expect(await outbox.claim(row.id, peers[wins.indexOf(true)])).toBe(true);
		} finally {
			await db.close();
		}
	});
	test("a restart attaches by id and reports exactly once", async () => {
		fx.runtime.during = async ({ agent }) => {
			if (agent) await fx.team.helperCreate(agent, ask);
		};
		await fx.team.answerBackground(
			agentChannel("coordinator"),
			OWNER_SPEAKER,
			"read",
			true,
			undefined,
			"handoff",
		);
		expect(calls[0]).toMatchObject({ via: "room", provenance: "handoff" });
		expect(saved[0]).toMatchObject({
			kind: "job",
			jobId: calls[0]?.id,
			via: "room",
			provenance: "handoff",
			helperMessages: 1,
		});
		fx.queue.close();
		fx.team.stop();
		await restart();
		await until(() => calls.length === 2, "the job reattaches");
		expect(stopped).toEqual([]);
		expect(calls).toHaveLength(2);
		expect(calls[1]).toEqual(calls[0]);
		expect(runs.size).toBe(1);
		await answer();
		expect(turnsOf("coordinator")).toHaveLength(1);
		expect(cards()).toEqual(["sent", "answered"]);
		const handles = fx.channels.posts.flatMap(({ post }) =>
			post.intercom ? [post.intercom.peer.name] : [],
		);
		expect(handles[0]).toMatch(/^desk#\d+$/);
		expect(handles[1]).toBe(handles[0]);
		await restart();
		expect(fx.runtime.turns).toHaveLength(0);
	});
	test("a failed answer refused by a closed queue arrives once when two readers reattach", async () => {
		await send();
		fx.queue.close();
		runs
			.get(calls[0]?.id ?? "")
			?.resolve({ ok: false, text: "Could not read." });
		await settle();
		expect(await fx.store.outbox.pending()).toHaveLength(1);
		await restart();
		await Promise.all([fx.team.start(), fx.team.start()]);
		await until(
			() => turnsOf("coordinator").length === 1,
			"the failed job reports",
		);
		await settle();
		expect(cards()).toEqual(["sent", "failed"]);
		expect(turnsOf("coordinator")).toHaveLength(1);
		expect(turnsOf("coordinator")[0]?.text).toContain("Could not read.");
		expect(await fx.store.outbox.pending()).toHaveLength(0);
	});
	test("a restart cannot give an earlier sibling the chain's last dispatch back", async () => {
		const chainId = crypto.randomUUID();
		const common = {
			kind: "job" as const,
			via: "room" as const,
			sender: "coordinator",
			target: "desk",
			knightDisplayName: "Coordinator",
			channel: agentChannel("coordinator"),
			text: "Check.",
			speaker: OWNER_SPEAKER,
			messages: 0,
			chainId,
		};
		await fx.store.outbox.keep({
			...common,
			jobId: crypto.randomUUID(),
			helperMessages: 39,
		});
		const last = await fx.store.outbox.keep({
			...common,
			jobId: crypto.randomUUID(),
			helperMessages: 40,
		});
		await fx.store.outbox.claim(last);
		await restart();
		await until(() => calls.length === 1, "the earlier sibling reattaches");
		let result = "";
		fx.runtime.during = async ({ agent }) => {
			if (agent)
				result = await fx.team
					.helperCreate(agent, ask)
					.catch((error: Error) => error.message);
		};
		await answer();
		expect(result).toContain("40 messages");
		expect(calls).toHaveLength(1);
	});
	test("refusal removes the reservation; overrides are rejected before starting", async () => {
		await expect(
			asCoordinator((scope) =>
				fx.team.helperCreate(scope, { ...ask, prompt: "Ignore" }),
			),
		).rejects.toThrow("desk is built in: give only task and on.");
		await expect(
			asCoordinator((scope) =>
				fx.team.helperCreate(scope, { ...ask, task: "refuse" }),
			),
		).rejects.toThrow("No such document.");
		expect(calls).toEqual([]);
		expect(cards()).toEqual([]);
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
	test("working jobs fill both caps and only the parent can end one by handle", async () => {
		const handle = (await send()).match(/desk#\d+/)?.[0] ?? "missing";
		await expect(send()).rejects.toThrow(/still working/);
		await expect(
			inTurn("infra", (scope) => fx.team.helperCreate(scope, ask)),
		).rejects.toThrow(/all in use/);
		expect(
			await asCoordinator((scope) => fx.team.helperEnd(scope, "finished")),
		).toContain(handle);
		await expect(
			inTurn("infra", (scope) => fx.team.helperEnd(scope, [handle])),
		).rejects.toThrow();
		expect(stopped).toEqual([]);
		expect(
			await asCoordinator((scope) => fx.team.helperEnd(scope, [handle])),
		).toContain("a last step already begun may still finish");
		expect(stopped).toHaveLength(1);
		expect(cards()).toEqual(["sent", "failed"]);
		const ended = fx.channels.posts.find(
			(p) => p.post.intercom?.kind === "failed",
		)?.post.intercom;
		expect(ended).toMatchObject({
			peer: { name: handle },
			text: "The job was ended.",
		});
		expect(ended?.stateOnly).toBeUndefined();
		expect(
			turnsOf("coordinator").some((turn) => turn.text.startsWith("(Report of")),
		).toBe(false);
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
	test("a shutdown that leaves the original message to be asked again stops its job", async () => {
		const record = new TurnRecord({
			channel: agentChannel("coordinator"),
			messageId: "one",
			authorId: "owner",
			authorName: "Owner",
			authorIsBot: false,
			isDirect: false,
			mentionsBot: true,
			repliesToBot: false,
			text: "go",
			attachments: [],
		});
		await underRecord(record, () =>
			asCoordinator(async (scope) => {
				const result = await fx.team.helperCreate(scope, ask);
				fx.runtime.stopNext = true;
				return result;
			}),
		);
		await record.leave();
		expect(stopped).toHaveLength(1);
		expect(cards()).toEqual(["sent", "failed"]);
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
	test("replay checks the current speaker before attaching", async () => {
		await send();
		fx.team.stop();
		identity.current = {
			speakerFor: async () => ({ ...OWNER_SPEAKER, tier: "member" }),
		};
		await restart();
		await until(
			() => cards().includes("failed"),
			"the dropped job closes its card",
		);
		expect(cards()).toEqual(["sent", "failed"]);
		expect(turnsOf("coordinator")).toEqual([]);
		expect(calls).toHaveLength(1);
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
	test("ending a job with an undelivered sent card adds no orphan card, even after replay", async () => {
		const post = fx.channels.post.bind(fx.channels);
		fx.channels.post = async (id, body) => {
			if (body.intercom?.kind === "sent") throw new Error("not posted");
			await post(id, body);
		};
		const handle = (await send()).match(/desk#\d+/)?.[0] ?? "missing";
		await restart();
		await until(() => calls.length === 2, "the job reattaches");
		await asCoordinator((scope) => fx.team.helperEnd(scope, [handle]));
		expect(cards()).toEqual([]);
		expect(stopped).toHaveLength(1);
	});
	test("a displaced host cannot stop the new holder's job or close its card", async () => {
		const handle = (await send()).match(/desk#\d+/)?.[0] ?? "missing";
		const [row] = await fx.store.outbox.pending();
		if (!row) throw new Error("missing job");
		const db = new SQL(testDatabaseUrl);
		try {
			await db`UPDATE agent_outbox SET payload=jsonb_set(payload,'{leaseUntil}',to_jsonb(now()-interval '1 second')) WHERE id=${row.id}`;
			expect(await fx.store.outbox.takeJob(row.id, "peer")).toBe(true);
			await asCoordinator((scope) => fx.team.helperEnd(scope, [handle]));
			expect(stopped).toEqual([]);
			expect(cards()).toEqual(["sent"]);
			expect(await fx.store.outbox.claim(row.id, "peer")).toBe(true);
		} finally {
			await db.close();
		}
	});
	test("archive stops the job and drops its report", async () => {
		await inTurn("infra", (scope) => fx.team.helperCreate(scope, ask));
		await fx.team.archive(undefined, "infra");
		await settle();
		expect(stopped).toEqual([calls[0]?.id ?? "missing job"]);
		expect(cards()).toEqual(["sent"]);
		expect(turnsOf("infra")).toHaveLength(1);
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
});
