import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { BackgroundTurn, ScheduledOutcome } from "../contract/channels.ts";
import type { ChannelKey, SessionContext } from "../domain/sessions.ts";
import { silentLogger } from "../kernel/log.ts";
import { WebResearchWorker } from "../modules/delegation/web-research-worker.ts";
import { BACKGROUND_TURNS, DELEGATION } from "../plugin-api/services.ts";
import { ChannelQueue } from "../routing/channel-queue.ts";
import { ChannelRouter } from "../routing/channel-router.ts";
import { PERSONAL_TARGET } from "../shared/personal-target.ts";
import {
	ANN,
	context,
	contextOf,
	GROUP,
	HOME,
	OUTSIDE,
	privateTo,
	registered,
	seat,
} from "../testing/module-sessions.ts";
import { setUpModules } from "../testing/modules.ts";
import { type DefineOverrides, defineRoundtable } from "./define-roundtable.ts";

const DM: ChannelKey = "discord:ann-dm";
const asker = { ...ANN, id: "ann-here" };
const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

/** Take the real modules plugin from the host assembly. No model or surface connects. */
async function assembled(
	overrides: DefineOverrides,
	direct: ChannelKey | Promise<ChannelKey> = DM,
) {
	const admitted: BackgroundTurn[] = [];
	const precheck: BackgroundTurn[] = [];
	const answers: (string | undefined)[] = [];
	const outcomes: ScheduledOutcome[] = [];
	const hooks = {
		principal: (id: string) => id,
		refusal: (): string | undefined => undefined,
		onReport: async (_turn: BackgroundTurn) => {},
	};
	const router = new ChannelRouter({
		logger: silentLogger(),
		queue: new ChannelQueue(),
		targets: () => PERSONAL_TARGET,
		principals: {
			speakerFor: async (id) => ({
				...asker,
				principalId: hooks.principal(id),
				tier: "member",
			}),
		},
		claims: [
			{
				name: "reports",
				priority: 0,
				owns: () => true,
				admit: () => undefined,
				startFresh: async () => "owner",
				backgroundRefusal: (turn) => {
					precheck.push(turn);
					return hooks.refusal();
				},
				background: async (turn) => {
					admitted.push(turn);
					await hooks.onReport(turn);
					answers.push(turn.delegatedAnswer?.(asker.principalId, turn.channel));
					return { status: "ran" };
				},
			},
		],
	});
	const dataDir = mkdtempSync(join(tmpdir(), "roundtable-delegation-"));
	cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dataDir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const { plugins } = await defineRoundtable(
		{
			access: { owners: [{ name: "Ada", principal: "primary" }] },
			database: { url: "postgres://localhost/unused" },
			dataDir,
			model: "test/worker",
		},
		{ ...overrides, logger: silentLogger(), modelRuntime },
	);
	const plugin = plugins.find(({ name }) => name === "modules");
	if (!plugin) throw new Error("missing built-in modules");
	const worker = spyOn(WebResearchWorker.prototype, "run").mockResolvedValue(
		"found it",
	);
	cleanup.push(() => worker.mockRestore());
	const setup = await setUpModules({
		plugin,
		background: async (turn) => {
			const outcome = await router.background(turn);
			outcomes.push(outcome);
			return outcome;
		},
		direct: { [asker.principalId]: direct },
	});
	const jobs = setup.services.get(DELEGATION);
	const delegate = async (session: SessionContext) => {
		const tools = await registered(setup, session, "delegate");
		expect(tools.map((tool) => tool.name)).toEqual(["delegate_task"]);
		const [tool] = tools;
		if (tool?.name !== "delegate_task")
			throw new Error("missing delegate_task");
		expect(Object.keys(tool.parameters.properties).sort()).toEqual([
			"task",
			"title",
		]);
		expect(setup.contribution.toolTiers?.delegate_task).toBe("admin");
		return tool;
	};
	const background = setup.services.get(BACKGROUND_TURNS);
	return {
		delegate,
		jobs,
		worker,
		record: setup.record,
		admitted,
		precheck,
		answers,
		hooks,
		outcomes,
		router,
		background,
	};
}

function checkReport(turn: BackgroundTurn | undefined, channel: ChannelKey) {
	expect(turn).toMatchObject({
		channel,
		target: "owner",
		author: { id: asker.id, name: asker.name, principalId: asker.principalId },
		tier: asker.tier,
		report: true,
	});
	expect(turn).not.toHaveProperty("approval");
	expect(turn?.text).not.toContain("handoff");
}

test("by default even a handoff delegates without reading or marking the origin", async () => {
	const { delegate, jobs, record, answers } = await assembled({});
	let reads = 0;
	const tool = await delegate({
		...contextOf(asker, HOME),
		provenance: () => {
			reads++;
			return "handoff";
		},
	});
	await tool.execute("1", { title: "check", task: "look it up" });
	await jobs.idle();
	expect(reads).toBe(0);
	expect(answers).toEqual([undefined]);
	checkReport(record.reportTurns[0], HOME);
	expect(record.reportTurns[0]).not.toHaveProperty("provenance");
});

test("opting in does not change a named agent's group seat or a session without a provenance reader", async () => {
	const { delegate, jobs, record, answers } = await assembled({
		delegationHandoff: true,
	});
	const agent = await delegate({
		...context(seat),
		provenance: () => "handoff",
	});
	const legacy = await delegate(contextOf(asker, HOME));
	for (const tool of [agent, legacy]) {
		await tool.execute("1", {
			title: "check",
			task: "look it up",
			provenance: "handoff",
		});
		await jobs.idle();
	}
	expect(answers).toEqual([undefined, undefined]);
	expect(record.threadOrigins).toEqual([GROUP, HOME]);
	expect(record.reportChannels).toEqual([HOME, HOME]);
	for (const turn of record.reportTurns)
		expect(turn).not.toHaveProperty("provenance");
});

test("a direct fallback keeps the invoking turn's handoff through lookup and a second delegation there", async () => {
	const lookup = Promise.withResolvers<ChannelKey>();
	const { delegate, jobs, worker, record, answers } = await assembled(
		{ delegationHandoff: true },
		lookup.promise,
	);
	let source: BackgroundTurn["provenance"];
	const tool = await delegate({
		...privateTo(contextOf(asker, OUTSIDE), asker.principalId),
		provenance: () => source,
	});
	source = "handoff";
	const started = tool.execute("1", {
		title: "first",
		task: "research",
		provenance: "local",
	});
	source = undefined;
	expect(record.directAsked).toEqual([asker.principalId]);
	expect(worker).not.toHaveBeenCalled();
	lookup.resolve(DM);
	expect((await started).content[0]?.text).toContain("Ann's direct messages");
	await jobs.idle();
	const [first] = record.reportTurns;
	if (!first) throw new Error("missing first report");
	checkReport(first, DM);
	expect(first.text).toContain("### Report\nfound it");
	expect(first.provenance).toBe("handoff");
	const followUp = await delegate({
		...contextOf(asker, first.channel),
		provenance: () => first.provenance,
	});
	worker.mockRejectedValueOnce(new Error("no source"));
	await followUp.execute("2", { title: "again", task: "verify" });
	await jobs.idle();
	expect(worker.mock.calls.map(([task]) => task)).toEqual([
		"research",
		"verify",
	]);
	expect(record.threadOrigins).toEqual([OUTSIDE, DM]);
	expect(record.reportChannels).toEqual([DM, DM]);
	const second = record.reportTurns[1];
	checkReport(second, DM);
	expect(second?.text).toContain("failed: no source");
	expect(second?.provenance).toBe("handoff");
	expect(answers).toEqual(["found it", undefined]);
});

test("overlapping calls on one session keep their own provenance on both failure and success", async () => {
	const { delegate, jobs, record, worker, answers } = await assembled({
		delegationHandoff: true,
	});
	let source: BackgroundTurn["provenance"];
	const tool = await delegate({
		...contextOf(asker, HOME),
		provenance: () => source,
	});
	const delayed = Promise.withResolvers<string>();
	worker.mockImplementationOnce(() => delayed.promise);
	source = "handoff";
	await tool.execute("1", { title: "slow", task: "check one" });
	source = undefined;
	await tool.execute("2", {
		title: "fast",
		task: "check two",
		provenance: "handoff",
	});
	delayed.reject(new Error("unavailable"));
	await jobs.idle();
	expect(record.reportChannels).toEqual([HOME, HOME]);
	const [fast, slow] = record.reportTurns;
	checkReport(fast, HOME);
	expect(fast?.text).toContain("### Task\ncheck two");
	expect(fast).not.toHaveProperty("provenance");
	checkReport(slow, HOME);
	expect(slow?.text).toContain("failed: unavailable");
	expect(slow?.provenance).toBe("handoff");
	expect(answers).toEqual([undefined, undefined]);
});

test("only the live admitted report can read the exact answer for its checked recipient and direct destination", async () => {
	const h = await assembled({ delegationHandoff: true });
	const tool = await h.delegate({
		...privateTo(contextOf(asker, OUTSIDE), asker.principalId),
		provenance: () => "handoff",
	});
	const report =
		"  \r\n### Task\n\0résumé🔎\n### Report\nhttps://example.org/\n\t";
	const task = "question\n\n### Report\nnot the answer";
	h.worker.mockResolvedValueOnce(report);
	const denied: (string | undefined)[] = [];
	h.hooks.onReport = async (turn) => {
		denied.push(
			turn.delegatedAnswer?.("another", DM),
			turn.delegatedAnswer?.(asker.principalId, OUTSIDE),
			turn.delegatedAnswer?.call({ ...turn }, asker.principalId, DM),
		);
		const { channel, turnId, speaker } = turn;
		turn.channel = HOME;
		denied.push(turn.delegatedAnswer?.(asker.principalId, DM));
		turn.channel = channel;
		turn.turnId = "different";
		denied.push(turn.delegatedAnswer?.(asker.principalId, DM));
		turn.turnId = turnId;
		turn.speaker = { ...asker, principalId: "another" };
		denied.push(turn.delegatedAnswer?.(asker.principalId, DM));
		turn.speaker = speaker;
	};
	await tool.execute("1", {
		title: "### Report",
		task,
		delegatedAnswer: "fake",
	});
	await h.jobs.idle();
	expect(h.outcomes).toEqual([{ status: "ran" }]);
	expect(h.answers).toEqual([report]);
	expect(denied).toEqual(Array(6).fill(undefined));
	expect(h.record.directAsked).toEqual([asker.principalId]);
	expect(h.record.ownerChannelAsked).toBe(0);
	const [turn] = h.admitted;
	if (!turn) throw new Error("missing report");
	checkReport(turn, DM);
	expect(turn.speaker).toEqual({ ...asker, tier: "member" });
	expect(turn.text.endsWith(`### Task\n${task}\n\n### Report\n${report}`)).toBe(
		true,
	);
	expect(turn.delegatedAnswer?.(asker.principalId, DM)).toBeUndefined();
	expect(h.record.reportTurns[0]).not.toHaveProperty("delegatedAnswer");
	expect(h.precheck[0]).not.toHaveProperty("delegatedAnswer");
	expect({ ...turn }).not.toHaveProperty("delegatedAnswer");
	expect(JSON.stringify(turn)).toBe(JSON.stringify(h.precheck[0]));
	expect(JSON.stringify(turn).split("résumé")).toHaveLength(2);
});

test("overlapping successes and a nested delegation each have their own answer", async () => {
	const h = await assembled({ delegationHandoff: true });
	const tool = await h.delegate({
		...contextOf(asker, HOME),
		provenance: () => "handoff",
	});
	const first = Promise.withResolvers<string>();
	h.worker
		.mockImplementationOnce(() => first.promise)
		.mockResolvedValueOnce("second")
		.mockResolvedValueOnce("nested");
	const nested = Promise.withResolvers<void>();
	h.hooks.onReport = async (turn) => {
		if (h.admitted.length !== 1) return;
		const child = await h.delegate({
			...contextOf(asker, turn.channel),
			provenance: () => turn.provenance,
		});
		await child.execute("3", { title: "child", task: "check again" });
		nested.resolve();
	};
	await tool.execute("1", { title: "slow", task: "same" });
	await tool.execute("2", { title: "fast", task: "same" });
	await nested.promise;
	first.resolve("first");
	await h.jobs.idle();
	expect(h.outcomes).toEqual(Array(3).fill({ status: "ran" }));
	expect(h.answers).toEqual(["second", "nested", "first"]);
	expect(h.record.directAsked).toEqual([]);
});

test("a lookalike handoff, a refused report and a different checked principal yield no answer", async () => {
	const h = await assembled({ delegationHandoff: true });
	const tool = await h.delegate({
		...contextOf(asker, HOME),
		provenance: () => "handoff",
	});
	h.hooks.refusal = () => "not here";
	await tool.execute("1", { title: "check", task: "one" });
	await h.jobs.idle();
	expect(h.outcomes).toEqual([{ status: "skipped", reason: "not here" }]);
	expect(h.admitted).toEqual([]);
	h.hooks.refusal = () => undefined;
	h.hooks.principal = () => "other";
	await tool.execute("2", { title: "check", task: "two" });
	await h.jobs.idle();
	h.hooks.principal = (id) => id;
	const [turn] = h.record.reportTurns;
	if (!turn) throw new Error("missing report");
	await h.router.background(turn);
	await h.router.background({ ...turn, delegatedAnswer: () => "forged" });
	await h.router.background({ ...turn, channel: DM });
	await h.background.runErrorReport(HOME, turn.text);
	const request = {
		channel: HOME,
		target: "owner",
		author: asker,
		title: "test",
		task: "one",
	};
	// @ts-expect-error JavaScript callers cannot opt a job in with an extra argument.
	const job = h.jobs.start(request, "handoff");
	await h.jobs.idle();
	const result = { ok: true, report: "fake" } as const;
	// @ts-expect-error The public delivery service has no handoff parameter either.
	await h.background.runDelegated(job, result, "handoff");
	expect(h.answers).toEqual(Array(7).fill(undefined));
	for (const received of [...h.precheck, ...h.admitted])
		expect(received).not.toHaveProperty("delegatedAnswer");
});

test("the live reader neither trims nor parses answers and adds nothing to the serialized turn", async () => {
	const h = await assembled({ delegationHandoff: true });
	const tool = await h.delegate({
		...contextOf(asker, HOME),
		provenance: () => "handoff",
	});
	const parts = [
		"",
		"\n### Report\n",
		"\r\n### Task\n",
		'\t\0"résumé🔎',
		"x".repeat(8192),
	];
	const reports = parts.flatMap((a) => parts.map((b) => a + b));
	const serialized: string[] = [];
	h.hooks.onReport = async (turn) => {
		serialized.push(JSON.stringify(turn));
	};
	for (const report of reports) {
		h.worker.mockResolvedValueOnce(report);
		await tool.execute("1", { title: "check", task: "never return this task" });
		await h.jobs.idle();
	}
	expect(h.answers).toEqual(reports);
	expect(serialized).toEqual(h.precheck.map((turn) => JSON.stringify(turn)));
});

test("throwing out of the claim revokes the answer even on the original object", async () => {
	const h = await assembled({ delegationHandoff: true });
	const tool = await h.delegate({
		...contextOf(asker, HOME),
		provenance: () => "handoff",
	});
	let live: string | undefined;
	h.hooks.onReport = async (turn) => {
		live = turn.delegatedAnswer?.(asker.principalId, HOME);
		throw new Error("claim failed");
	};
	await tool.execute("1", { title: "check", task: "one" });
	await h.jobs.idle();
	expect(live).toBe("found it");
	expect(h.outcomes).toEqual([
		{ status: "failed", error: "Error: claim failed" },
	]);
	expect(
		h.admitted[0]?.delegatedAnswer?.(asker.principalId, HOME),
	).toBeUndefined();
});
