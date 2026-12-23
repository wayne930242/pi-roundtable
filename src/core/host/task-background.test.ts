import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { SQL } from "bun";
import {
	taskChannel,
	taskHelperChannel,
	todoChannel,
} from "../domain/task-channel.ts";
import { WebResearchWorker } from "../modules/delegation/web-research-worker.ts";
import { Scheduler } from "../modules/schedules/scheduler.ts";
import {
	BACKGROUND_TURNS,
	DELEGATION,
	SCHEDULES,
} from "../plugin-api/services.ts";
import { describeDb, requireDatabase } from "../testing/database.ts";
import {
	must,
	type TaskHost,
	taskHost,
} from "../testing/task-background-fixture.ts";

const FIVE = [
	"delegate_task",
	"schedule_cancel",
	"schedule_create",
	"schedule_list",
	"schedule_update",
];
// The first host migrates an empty database, which takes a busy machine more than five seconds.
setDefaultTimeout(20_000);

const hosts: TaskHost[] = [];
async function boot(...args: Parameters<typeof taskHost>) {
	const h = await taskHost(...args);
	hosts.push(h);
	return h;
}
afterEach(async () => {
	for (const h of hosts.splice(0)) {
		await h.sql`DELETE FROM schedules`;
		await h.stop();
	}
});
const five = (tools: { tools: string[] }[]) =>
	tools
		.flatMap((extension) => extension.tools)
		.filter((name) => FIVE.includes(name))
		.sort();

describeDb("schedules and delegated work in a task conversation", () => {
	test("a task conversation has the tools of the knight's room", async () => {
		const h = await boot();
		const { scope } = await h.begin();
		const room = must(h.server.team.roomsOf("scout")[0]);
		expect(
			five(
				await h.host.sessionTools({ name: "scout", session: room, home: room }),
			),
		).toEqual(FIVE);
		expect(five(await h.host.sessionTools(scope))).toEqual(FIVE);
	});

	test("a due schedule starts a turn in its task conversation", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const { id: schedule } = await h.store(channel);
		const before = h.runtime.turns.length;
		await h.tick();
		expect(await h.status(schedule)).toBe("ran");
		expect(h.runtime.turns.slice(before)).toMatchObject([
			{
				channel,
				agent: {
					name: "scout",
					task: { taskId: task.id, conversationId: id },
				},
				speaker: { principalId: h.speaker.principalId, tier: "owner" },
			},
		]);
	});

	test("no other session of a knight gains a tool", async () => {
		const h = await boot();
		const { task, id, scope } = await h.begin();
		const tools = async (change: Partial<typeof scope>) =>
			five(await h.host.sessionTools({ ...scope, ...change }));
		const helper = taskHelperChannel();
		const todo = todoChannel();
		const seat = `${must(h.server.team.roomsOf("scout")[0])}@council` as const;
		// A one-call helper, a to-do's session, a seat, and scopes that do not match the ledger.
		expect(
			await tools({ home: helper, session: helper, task: undefined }),
		).toEqual([]);
		expect(await tools({ home: todo, session: todo })).toEqual([]);
		expect(await tools({ session: seat, group: "council" })).toEqual([]);
		expect(await tools({ task: undefined })).toEqual([]);
		expect(await tools({ name: "guide" })).toEqual([]);
		expect(
			await tools({ task: { taskId: "another", conversationId: id } }),
		).toEqual([]);
		const other = crypto.randomUUID();
		expect(
			await tools({
				home: taskChannel(other),
				session: taskChannel(other),
				task: { taskId: task.id, conversationId: other },
			}),
		).toEqual([]);
		expect(await tools({})).toEqual(FIVE);
		await h.book.change(task, { kind: "assign", agent: "guide" });
		expect(await tools({})).toEqual([]);
	});

	test("a schedule made in the conversation comes back there as a handoff nobody is present in", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const answer = await h.during(id, "schedule_create", {
			title: "Morning numbers",
			prompt: "Read the numbers again.",
			in_minutes: 5,
			time_limit_minutes: 45,
		});
		const [made] = await h.schedules.all();
		const schedule = must(made);
		expect(answer).toContain(`Scheduled #${schedule.id}`);
		expect(schedule).toMatchObject({
			channel,
			createdById: h.speaker.principalId,
			createdTier: "owner",
			timeLimitMinutes: 45,
		});
		const before = h.runtime.turns.length;
		await h.tick();
		expect(h.runtime.turns).toHaveLength(before);
		await h.tick(6);
		expect(h.runtime.turns).toHaveLength(before + 1);
		const turn = must(h.runtime.turns.at(-1));
		expect(turn).toMatchObject({
			channel,
			agent: { name: "scout", task: { taskId: task.id, conversationId: id } },
			speaker: { principalId: h.speaker.principalId },
			provenance: "handoff",
			unattended: true,
			timeLimitMs: 45 * 60_000,
			handle: { cause: { kind: "schedule", name: "Morning numbers" } },
		});
		for (const flag of [turn.byMessage, turn.interactive, turn.confirmed])
			expect(flag).not.toBe(true);
		const history = await h.history(id);
		expect(history.slice(-2)).toEqual([
			{
				role: "handoff",
				text: expect.stringContaining("Read the numbers again."),
			},
			{ role: "assistant", text: "scout ok" },
		]);
		expect(await h.book.statusCards()).toMatchObject([
			{ conversationId: id, status: "idle" },
		]);
		expect((await h.book.get(task.id))?.sessions).toHaveLength(1);
		// A one-time schedule is gone, and nothing is left to run twice.
		expect(await h.schedules.all()).toEqual([]);
		await h.tick(12);
		expect(h.runtime.turns).toHaveLength(before + 1);
	});

	test("a delegated report comes back as a turn of the same conversation", async () => {
		const h = await boot();
		const { id, channel } = await h.begin();
		const worker = spyOn(WebResearchWorker.prototype, "run").mockResolvedValue(
			"The source says 42.",
		);
		try {
			const before = h.runtime.turns.length;
			expect(
				await h.during(id, "delegate_task", {
					title: "Look it up",
					task: "Find the number.",
				}),
			).toContain("the report comes back here");
			const delegator = h.host.context.services.get(DELEGATION);
			if (!("idle" in delegator) || typeof delegator.idle !== "function")
				throw new Error("not the built-in delegator");
			await delegator.idle();
			expect(h.runtime.turns).toHaveLength(before + 2);
			expect(h.runtime.turns.at(-1)).toMatchObject({
				channel,
				provenance: "handoff",
				unattended: true,
				text: expect.stringContaining("The source says 42."),
				handle: { cause: { kind: "report", name: "Look it up" } },
			});
			expect((await h.history(id)).at(-2)).toMatchObject({
				role: "handoff",
				text: expect.stringContaining("Look it up"),
			});
		} finally {
			worker.mockRestore();
		}
	});

	test("it waits for a running turn of the task, in this conversation or another one", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const more = await h.book.change(must(await h.book.get(task.id)), {
			kind: "newSession",
		});
		const sibling = must(
			more.sessions.find((s) => s.conversationId !== id),
		).conversationId;
		for (const busy of [id, sibling]) {
			const { id: schedule } = await h.store(channel);
			const turn = await h.occupy(busy);
			const before = h.runtime.turns.length;
			await h.fire();
			await Bun.sleep(300);
			expect(h.runtime.turns).toHaveLength(before);
			// A note the running turn leaves bumps the revision and is no reason to drop the run.
			await h.ledger
				.forTurn({
					agent: {
						name: "scout",
						session: `agenttask:${busy}`,
						home: `agenttask:${busy}`,
						task: { taskId: task.id, conversationId: busy },
					},
					channel: `agenttask:${busy}`,
					speaker: h.speaker,
				})
				.change(must(await h.book.get(task.id)), {
					kind: "progress",
					text: "half way",
				});
			expect((await turn.release()).ok).toBe(true);
			await h.clock.idle();
			expect(await h.status(schedule)).toBe("ran");
			expect(h.runtime.turns).toHaveLength(before + 1);
			expect(h.runtime.turns.at(-1)).toMatchObject({ channel });
			await h.schedules.remove(schedule);
		}
	});

	test("it waits for a turn that another process runs", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const { id: schedule } = await h.store(channel);
		const lease = crypto.randomUUID();
		const pool = new SQL(requireDatabase(), { max: 1 });
		try {
			await pool`SELECT pg_advisory_lock(hashtextextended(${lease}, 560))`;
			await h.sql`INSERT INTO ledger_turn_requests (conversation_id, request_id, lease, pending)
				VALUES (${id}, ${crypto.randomUUID()}, ${lease}, false)`;
			await h.sql`INSERT INTO ledger_task_mains (team_id,owner_id,task_id,lease,runner_scope,runner_pid)
				SELECT team_id, owner_id, id, ${lease}, NULL, 1 FROM ledger_tasks WHERE id=${task.id}`;
			const before = h.runtime.turns.length;
			const submit = spyOn(
				must(h.server.team.taskConversation),
				"withSubmission",
			);
			await h.fire();
			await Bun.sleep(2500);
			// It looks and waits; it does not use up its attempts on a task that is taken.
			expect(submit).not.toHaveBeenCalled();
			expect(h.runtime.turns).toHaveLength(before);
			await pool`SELECT pg_advisory_unlock(hashtextextended(${lease}, 560))`;
			await h.clock.idle();
			expect(await h.status(schedule)).toBe("ran");
			expect(h.runtime.turns).toHaveLength(before + 1);
		} finally {
			await pool.close();
		}
	});

	test("a run whose turn was dispatched is never sent again, whatever fails after it", async () => {
		const h = await boot();
		const { channel } = await h.begin();
		const { id } = await h.store(channel);
		const before = h.runtime.turns.length;
		const conversations = must(h.server.team.taskConversation);
		const submit = must(conversations.withSubmission);
		spyOn(conversations, "withSubmission").mockImplementation(
			async (...args) => {
				await submit(...args);
				throw new Error("the connection was lost");
			},
		);
		await h.fire();
		await h.clock.idle();
		expect(h.runtime.turns).toHaveLength(before + 1);
		expect(await h.status(id)).toBe(
			"failed: the turn did not end as it should (the connection was lost)",
		);
	});

	test("two schedulers and a restart run one occurrence once", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const { channel } = await h.begin();
		const { id: schedule } = await h.store(channel);
		const { services, logger } = h.host.context;
		const peer = new Scheduler({
			store: services.get(SCHEDULES),
			runner: services.get(BACKGROUND_TURNS),
			logger,
		});
		const before = h.runtime.turns.length;
		await Promise.all([h.clock.tick(), peer.tick()]);
		await Promise.all([h.clock.idle(), peer.idle()]);
		expect(h.runtime.turns).toHaveLength(before + 1);
		expect(await h.status(schedule)).toBe("ran");
		hosts.splice(hosts.indexOf(h), 1);
		await h.stop();
		const next = await boot(team);
		await next.tick();
		expect(next.runtime.turns).toHaveLength(0);
		// The next occurrence runs in the same conversation of the restarted host.
		const due = must((await next.schedules.get(schedule))?.nextRun);
		await next.tick((due.getTime() - Date.now()) / 60_000 + 1);
		expect(next.runtime.turns).toMatchObject([{ channel }]);
	});

	test("a turn that waits behind a running one stops with the host and is not sent", async () => {
		const h = await boot();
		const { id, channel } = await h.begin();
		await h.store(channel);
		const turn = await h.occupy(id);
		const before = h.runtime.turns.length;
		await h.fire();
		hosts.splice(hosts.indexOf(h), 1);
		const stopped = h.stop();
		await turn.release();
		await stopped;
		expect(h.runtime.turns).toHaveLength(before);
	});
});
