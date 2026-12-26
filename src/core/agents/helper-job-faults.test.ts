import { beforeEach, expect, test } from "bun:test";
import type {
	HelperJob,
	HelperKind,
	HelperRun,
} from "../plugin-api/helper-kind.ts";
import { ToolRefusal } from "../plugin-api/tool-turn.ts";
import { turnYolo } from "../runtime/extensions/yolo.ts";
import { describeDb } from "../testing/database.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";
import { registeredTools, toolNamed } from "../testing/run-tool.ts";
import { until } from "../testing/surface-contract-support.ts";
import {
	agentChannel,
	fx,
	identity,
	restart,
	settle,
	useTeamFixture,
} from "./agent-team-fixture.ts";
import { asCoordinator, inTurn, SCOUT, turnsOf } from "./helper-test-kit.ts";

const ask = { preset: "desk", task: "Read." };
const calls: HelperJob[] = [];
let began = Promise.withResolvers<void>();
let late = Promise.withResolvers<HelperRun>();
let report = Promise.withResolvers<{ ok: boolean; text: string }>();
let mode = "";
let stops = 0;
const run = (): HelperRun => ({
	report: report.promise,
	async stop() {
		stops++;
		if (mode === "stop rejects") throw new Error("stop error");
		if (mode === "stop hangs") return new Promise<void>(() => {});
	},
});
const desk: HelperKind = {
	name: "desk",
	displayName: "Desk",
	about: "Read a file.",
	guide: "Name the file.",
	admits: ({ speaker, via, provenance }) =>
		speaker.tier === "owner" && !(via === "room" && provenance === "handoff"),
	async start(job) {
		calls.push(job);
		began.resolve();
		if (mode === "hang") return late.promise;
		if (mode === "refuse") throw new ToolRefusal("No such document.");
		return run();
	},
};
const cards = () =>
	fx.channels.posts.flatMap(({ post }) =>
		post.intercom ? [post.intercom.kind] : [],
	);
const outcome = (promise: Promise<string>) =>
	promise.catch((err: Error) => err.message);
const within = <T>(promise: Promise<T>, ms = 1600) =>
	Promise.race([promise, Bun.sleep(ms).then(() => "still pending" as const)]);
const send = () => asCoordinator((s) => fx.team.helperCreate(s, ask));
const handoff = () =>
	fx.team.answerBackground(
		agentChannel("coordinator"),
		OWNER_SPEAKER,
		"remote",
		true,
		undefined,
		"handoff",
	);

describeDb("built-in helper fault isolation", () => {
	useTeamFixture({
		helperKinds: () =>
			mode === "gone" ? [] : [{ ...desk, private: mode.startsWith("private") }],
		privateReader: async () =>
			mode === "private owner"
				? OWNER_SPEAKER.principalId
				: mode === "private other"
					? "someone-else"
					: undefined,
		helpers: { perParent: 1, perHost: 3, archiveFinishedAfterHours: false },
	});
	beforeEach(() => {
		calls.length = 0;
		mode = "";
		stops = 0;
		began = Promise.withResolvers<void>();
		late = Promise.withResolvers<HelperRun>();
		report = Promise.withResolvers<{ ok: boolean; text: string }>();
	});
	test("a handoff stays marked for kinds across creation and messages without changing approvals", async () => {
		const decisions = new Map<string, string>();
		fx.runtime.during = async ({ agent }) => {
			if (!agent || decisions.has(agent.name)) return;
			decisions.set(
				agent.name,
				await outcome(fx.team.helperCreate(agent, ask)),
			);
			if (agent.name === "coordinator") {
				fx.team.message(agent, "doctor", "Check.");
				await fx.team.create(agent, {
					name: "mole",
					displayName: "Mole",
					prompt: "Review.",
					task: "Read.",
				});
			}
			if (agent.name === "mole")
				fx.team.message(agent, "infra", "Check again.");
		};
		await handoff();
		await settle();
		const modes = {
			peek: () => ({ yolo: true, longRunning: false }),
			autoApproved: () => undefined,
		};
		for (const name of ["coordinator", "doctor", "mole", "infra"]) {
			const turn = turnsOf(name)[0];
			if (!turn) throw new Error(`missing ${name}`);
			const approval = turnYolo({ modes }, turn)?.approve(
				{
					tool: "deploy",
					input: "{}",
					action: "deploy",
					holdClasses: ["deploy.run"],
				},
				{ speakerOnly: false },
			);
			expect(approval?.auto).toBe(
				["coordinator", "doctor"].includes(name) ? undefined : "yolo",
			);
			expect(decisions.get(name)).toContain("unavailable");
		}
		expect(calls).toEqual([]);
	});
	test("a created knight's outbox message keeps the helper-only handoff on replay", async () => {
		fx.runtime.during = async ({ agent }) => {
			if (agent?.name === "coordinator")
				await fx.team.create(agent, {
					name: "mole",
					displayName: "Mole",
					prompt: "Review.",
					task: "Read.",
				});
			if (agent?.name === "mole") {
				fx.queue.close();
				fx.team.message(agent, "infra", "Check.");
			}
		};
		await handoff();
		await settle();
		const deadline = Date.now() + 2000;
		while (fx.team.busy().length && Date.now() < deadline) await Bun.sleep(5);
		const [entry] = await fx.store.outbox.pending();
		expect(entry?.kind).toBe("message");
		expect(entry?.provenance).toBeUndefined();
		let result = "";
		await restart(async ({ agent }) => {
			if (agent?.name === "infra")
				result = await outcome(fx.team.helperCreate(agent, ask));
		});
		expect(result).toContain("unavailable");
		expect(turnsOf("infra")[0]?.provenance).toBeUndefined();
		expect(calls).toEqual([]);
	});
	test("a non-admitted tool call with extra fields refuses without naming the kind", async () => {
		const response = await inTurn(
			"infra",
			async (scope) => {
				const tools = await registeredTools(fx.team.extension(scope));
				return outcome(
					toolNamed(tools, "helper_create")
						.execute("x", { ...ask, prompt: "x" })
						.then((r) => r.content[0]?.text ?? ""),
				);
			},
			{ ...OWNER_SPEAKER, tier: "member" },
		);
		expect(response).toContain("unavailable");
		expect(response).not.toContain("desk");
	});
	test("a refused start leaves the oldest finished knight in place", async () => {
		await asCoordinator((s) => fx.team.helperCreate(s, SCOUT));
		mode = "refuse";
		expect(await outcome(send())).toBe("No such document.");
		expect(fx.team.helpersOf("coordinator").map((a) => a.name)).toEqual([
			"coordinator-1",
		]);
	});
	test("two creates cannot reserve the same finished knight or archive it before start", async () => {
		await asCoordinator((s) => fx.team.helperCreate(s, SCOUT));
		mode = "hang";
		const result = await asCoordinator(async (s) => {
			const a = outcome(fx.team.helperCreate(s, ask));
			await began.promise;
			const b = await within(outcome(fx.team.helperCreate(s, ask)));
			const before = fx.team.helpersOf("coordinator").map((a) => a.name);
			late.resolve(run());
			return { before, a: await a, b };
		});
		expect(result.before).toEqual(["coordinator-1"]);
		expect(result.b).toContain("still working");
		expect(result.a).toContain("was archived");
		expect(calls).toHaveLength(1);
	});
	test("an unfinished start cannot stall another knight or its own archive; stop the late run", async () => {
		mode = "hang";
		let pending: Promise<string> | undefined;
		await inTurn("infra", async (s) => {
			pending = outcome(fx.team.helperCreate(s, ask));
			await began.promise;
		});
		const second = await within(
			asCoordinator((s) => fx.team.helperCreate(s, SCOUT)),
		);
		const archive = await within(fx.team.archive(undefined, "infra"));
		late.resolve(run());
		await pending;
		await settle();
		expect(second).toContain("Created");
		expect(archive).not.toBe("still pending");
		expect(stops).toBe(1);
		expect(await fx.store.outbox.pending()).toEqual([]);
	}, 10000);
	test("a hanging reattach cannot hold later mail or startup; a finite retry budget ends once", async () => {
		await send();
		await fx.store.outbox.keep({
			kind: "message",
			sender: "coordinator",
			target: "doctor",
			channel: agentChannel("doctor"),
			origin: agentChannel("coordinator"),
			text: "Kept words",
			speaker: OWNER_SPEAKER,
			messages: 1,
		});
		mode = "hang";
		fx.team.stop();
		const boot = restart();
		const early = await within(boot);
		if (early === "still pending") {
			late.resolve(run());
			await boot;
		}
		expect(early).not.toBe("still pending");
		expect(turnsOf("doctor")[0]?.text).toContain("Kept words");
		const id = calls[0]?.id ?? "missing";
		for (let attempt = 1; attempt <= 2; attempt++) {
			const until = Date.now() + 6000;
			while (Date.now() < until) {
				const [entry] = await fx.store.outbox.pending();
				if (!entry || ("timeouts" in entry && entry.timeouts === attempt))
					break;
				await Bun.sleep(25);
			}
			if (attempt === 1) {
				expect(await fx.store.outbox.pending()).toHaveLength(1);
				fx.team.stop();
				await restart();
			}
		}
		await settle();
		expect(calls.map((job) => job.id)).toEqual([id, id, id]);
		expect(cards().filter((c) => c === "failed")).toHaveLength(1);
		expect(
			turnsOf("coordinator").filter((t) =>
				t.text.includes("The helper failed."),
			),
		).toHaveLength(1);
		expect(await fx.store.outbox.pending()).toEqual([]);
		fx.team.stop();
		await restart();
		expect(calls).toHaveLength(3);
	}, 20000);
	test("a late first start is refused, freed and stopped, never promised again", async () => {
		mode = "hang";
		const result = await within(outcome(send()), 5500);
		late.resolve(run());
		await until(() => stops === 1, "the late run stops");
		expect(result).toContain("did not start in time");
		expect(await fx.store.outbox.pending()).toEqual([]);
		expect(cards()).toEqual([]);
		mode = "";
		expect(await send()).toContain("Working on it");
	}, 10000);
	test("a late reattachment watches the healthy job instead of stopping it", async () => {
		await send();
		fx.team.stop();
		mode = "hang";
		await restart();
		await until(() => calls.length === 2, "reattaching");
		await Bun.sleep(4200);
		late.resolve(run());
		report.resolve({ ok: true, text: "Done." });
		await until(
			() => turnsOf("coordinator").length === 1 || stops > 0,
			"late attachment settles",
		);
		expect(stops).toBe(0);
		expect(turnsOf("coordinator")[0]?.text).toContain("Done.");
	}, 10000);
	test("restart cannot evict a restored knight or stop its replacement", async () => {
		await asCoordinator((s) => fx.team.helperCreate(s, SCOUT));
		await send();
		await fx.team.restore("coordinator-1");
		fx.team.stop();
		await restart();
		report.resolve({ ok: true, text: "Finished." });
		await until(() => turnsOf("coordinator").length === 1, "the job reports");
		expect(stops).toBe(0);
		expect(fx.store.agent("coordinator-1")?.status).toBe("active");
		expect(turnsOf("coordinator")[0]?.text).toContain("Finished.");
	});
	for (const [fault, reason] of [
		["refuse", "No such document."],
		["gone", "no longer available"],
	] as const)
		test(`a kind that is ${fault} after restart gives the knight one reason`, async () => {
			await send();
			fx.team.stop();
			mode = fault;
			await restart();
			await until(
				() => turnsOf("coordinator").length === 1,
				"the failure reaches the sender",
			);
			expect(turnsOf("coordinator")[0]?.text).toContain(reason);
			expect(cards()).toEqual(["sent", "failed"]);
			expect(await fx.store.outbox.pending()).toEqual([]);
		});
	for (const scope of ["private owner", "private other", "private shared"]) {
		test(`the ${scope} room gets matching handles and only the owner alone sees the request`, async () => {
			mode = scope;
			await send();
			report.resolve({ ok: true, text: "Private answer." });
			await until(
				() => turnsOf("coordinator").length === 2,
				"the private report",
			);
			const intercom = fx.channels.posts.flatMap(({ post }) =>
				post.intercom ? [post.intercom] : [],
			);
			expect(intercom.map((c) => c.text)).toEqual([
				scope === "private owner" ? ask.task : "At work.",
				"Done.",
			]);
			expect(intercom.map((c) => c.stateOnly)).toEqual([
				scope === "private owner" ? undefined : true,
				true,
			]);
			expect(intercom[0]?.peer.name).toMatch(/^desk#\d+$/);
			expect(intercom[1]?.peer.name).toBe(intercom[0]?.peer.name);
		});
	}
	test("a private kind seals its call and keeps both card bodies out of the room", async () => {
		mode = "private";
		const response = await asCoordinator(async (scope) => {
			const tools = await registeredTools(fx.team.extension(scope));
			return toolNamed(tools, "helper_create").execute("private", ask);
		});
		expect(response).toMatchObject({
			details: { sealed: true, privateTo: OWNER_SPEAKER.principalId },
		});
		report.resolve({ ok: true, text: "Private question?" });
		await until(
			() => turnsOf("coordinator").length === 2,
			"the private report",
		);
		expect(turnsOf("coordinator")[1]).toMatchObject({ privateReport: true });
		expect(
			fx.channels.posts.flatMap(({ post }) =>
				post.intercom ? [post.intercom.text] : [],
			),
		).toEqual(["At work.", "Done."]);
		expect(
			fx.channels.posts.flatMap(({ post }) =>
				post.intercom ? [post.intercom.stateOnly] : [],
			),
		).toEqual([true, true]);
		expect(JSON.stringify(fx.channels.posts)).not.toContain(
			"Private question?",
		);
	});
	test("a report rejection wakes the knight with one failure and leaves no replay", async () => {
		await send();
		report.reject(new Error("private reason"));
		await until(
			() => turnsOf("coordinator").length === 2,
			"the failed job reports",
		);
		await settle();
		expect(cards()).toEqual(["sent", "failed"]);
		expect(turnsOf("coordinator")[1]?.text).toContain("The helper failed.");
		expect(await fx.store.outbox.pending()).toEqual([]);
	});
	for (const fault of ["stop rejects", "stop hangs"])
		test(`archive clears the session even if ${fault}`, async () => {
			await inTurn("infra", (s) => fx.team.helperCreate(s, ask));
			mode = fault;
			const before = fx.runtime.fresh.length;
			const result = await within(fx.team.archive(undefined, "infra"));
			expect(result).not.toBe("still pending");
			expect(fx.runtime.fresh.length).toBe(before + 1);
			expect(await fx.store.outbox.pending()).toEqual([]);
		});
	for (const fault of ["hang", "stop hangs", "reject report"])
		test(`task isolated from ${fault}`, async () => {
			mode = fault;
			const conversationId = crypto.randomUUID();
			identity.current = { speakerFor: async () => OWNER_SPEAKER };
			const task = await fx.team.taskConversation(
				OWNER_SPEAKER,
				{
					resolveSession: async () => ({
						conversationId,
						taskId: "42",
						agent: "infra",
					}),
				},
				conversationId,
			);
			let result = "";
			fx.runtime.during = async ({ agent }) => {
				if (!agent) return;
				const cancel = new AbortController();
				const pending = outcome(
					fx.team.helperCreate(agent, ask, cancel.signal),
				);
				await began.promise;
				await Bun.sleep(5);
				if (fault === "reject report")
					report.reject(new Error("private reason"));
				else cancel.abort();
				result = await within(pending);
			};
			const running = task.run("Check.");
			const finished = await within(running, 2200);
			late.resolve(run());
			await settle();
			expect(finished).not.toBe("still pending");
			expect(result).toContain(
				fault === "reject report" ? "The helper failed." : "unavailable",
			);
			expect(stops).toBe(fault === "reject report" ? 0 : 1);
		});
});
