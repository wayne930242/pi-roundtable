import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { WebResearchWorker } from "../modules/delegation/web-research-worker.ts";
import { DELEGATION, PRECHECKS } from "../plugin-api/services.ts";
import { describeDb } from "../testing/database.ts";
import {
	must,
	type TaskHost,
	taskHost,
} from "../testing/task-background-fixture.ts";

// The first host migrates an empty database, which takes a busy machine more than five seconds.
setDefaultTimeout(20_000);

const hosts: TaskHost[] = [];
async function boot() {
	const h = await taskHost();
	hosts.push(h);
	return h;
}
afterEach(async () => {
	for (const h of hosts.splice(0)) {
		await h.sql`DELETE FROM schedules`;
		await h.stop();
	}
});

type Begun = Awaited<ReturnType<TaskHost["begin"]>>;
const latest = async (h: TaskHost, { task }: Begun) =>
	must(await h.book.get(task.id));
const reassign = async (h: TaskHost, begun: Begun) =>
	h.book.change(await latest(h, begun), { kind: "assign", agent: "guide" });

/** What ends a conversation's right to its schedules, and what the schedule then says. */
const ENDS: [
	string,
	string,
	(h: TaskHost, begun: Begun) => Promise<unknown>,
][] = [
	[
		"completed",
		"the task is completed",
		async (h, b) => h.book.change(await latest(h, b), { kind: "complete" }),
	],
	[
		"archived",
		"the task is archived",
		async (h, b) => h.book.change(await latest(h, b), { kind: "archive" }),
	],
	["reassigned", "the task was reassigned", reassign],
	[
		"reassigned and given back",
		"the task was reassigned",
		async (h, b) =>
			h.book.change(await reassign(h, b), { kind: "assign", agent: "scout" }),
	],
	[
		"closed",
		"the conversation is closed",
		async (h, { id }) =>
			h.sql`INSERT INTO ledger_campaign_closings (conversation_id,result,evidence,unfinished) VALUES (${id},'done','file','[]')`,
	],
	[
		"left with an archived knight",
		"the knight is archived",
		async (h) => h.server.team.archive(undefined, "scout"),
	],
	[
		"left with another knight of the same name",
		"the knight was replaced",
		async (h) =>
			h.sql`UPDATE agents SET created_at = created_at + interval '1 second' WHERE name='scout'`,
	],
];

describeDb("a task conversation that takes no background turn", () => {
	for (const [name, reason, end] of ENDS)
		test(`a due schedule of a task ${name} is skipped and says why`, async () => {
			const h = await boot();
			const begun = await h.begin();
			const { id: schedule } = await h.store(begun.channel);
			await end(h, begun);
			const before = h.runtime.turns.length;
			const said = await h.history(begun.id);
			const task = await h.book.get(begun.task.id);
			await h.tick();
			expect(await h.status(schedule)).toBe(`skipped: ${reason}`);
			expect(h.runtime.turns).toHaveLength(before);
			expect(await h.history(begun.id)).toEqual(said);
			// The task is neither reopened nor given another conversation.
			expect(await h.book.get(begun.task.id)).toEqual(task);
		});

	for (const [name, reason, end] of ENDS.slice(0, 5))
		test(`a run that waits behind a turn is skipped when the task is ${name} meanwhile`, async () => {
			const h = await boot();
			const begun = await h.begin();
			const { id: schedule } = await h.store(begun.channel);
			const turn = await h.occupy(begun.id);
			const before = h.runtime.turns.length;
			await h.fire();
			await Bun.sleep(200);
			await end(h, begun);
			// The running turn's own answer may be refused by now; that is not the run under test.
			await turn.release().catch(() => undefined);
			await h.clock.idle();
			expect(await h.status(schedule)).toBe(`skipped: ${reason}`);
			expect(h.runtime.turns).toHaveLength(before);
		});

	test("a task reopened under the same assignment runs its schedule again", async () => {
		const h = await boot();
		const begun = await h.begin();
		const { id: schedule } = await h.store(begun.channel);
		await h.book.change(await latest(h, begun), { kind: "complete" });
		await h.tick();
		expect(await h.status(schedule)).toBe("skipped: the task is completed");
		await h.book.change(await latest(h, begun), { kind: "reopen" });
		const before = h.runtime.turns.length;
		const due = must((await h.schedules.get(schedule))?.nextRun);
		await h.tick((due.getTime() - Date.now()) / 60_000 + 1);
		expect(await h.status(schedule)).toBe("ran");
		expect(h.runtime.turns).toHaveLength(before + 1);
	});

	test("a conversation without a first turn is not started by a schedule", async () => {
		const h = await boot();
		const task = await h.book.change(
			await h.book.create({ title: "Numbers", assignee: "scout" }),
			{ kind: "newSession" },
		);
		const { conversationId } = must(task.sessions[0]);
		const { id: schedule } = await h.store(`agenttask:${conversationId}`);
		await h.tick();
		expect(await h.status(schedule)).toBe(
			"skipped: the conversation has not started",
		);
		expect(h.runtime.turns).toEqual([]);
	});

	test("a creator who lost the owner role runs nothing, also when the role goes while the run waits", async () => {
		const h = await boot();
		const { id, channel } = await h.begin();
		const { id: schedule } = await h.store(channel);
		const turn = await h.occupy(id);
		const before = h.runtime.turns.length;
		await h.fire();
		await Bun.sleep(200);
		// Written past the identity cache, as another process would.
		await h.sql`DELETE FROM principal_roles WHERE principal_id=${h.speaker.principalId}`;
		await turn.release().catch(() => undefined);
		await h.clock.idle();
		const { id: later } = await h.store(channel);
		await h.tick();
		for (const one of [schedule, later])
			expect(await h.status(one)).toBe(
				"skipped: its creator is no longer an owner",
			);
		expect(h.runtime.turns).toHaveLength(before);
	});

	test("a schedule kept at a lower tier, or made by someone else, runs nothing", async () => {
		const h = await boot();
		const { channel } = await h.begin();
		const { id: lower } = await h.store(channel, { createdTier: "admin" });
		await h.sql`INSERT INTO principals (id, display_name) VALUES ('someone-else', 'Bo') ON CONFLICT DO NOTHING`;
		await h.sql`INSERT INTO principal_roles (principal_id, role, source) VALUES ('someone-else', 'owner', 'config') ON CONFLICT DO NOTHING`;
		const { id: other } = await h.store(channel, {
			createdById: "someone-else",
		});
		const before = h.runtime.turns.length;
		await h.tick();
		expect(await h.status(lower)).toBe(
			"skipped: its creator is no longer an owner",
		);
		expect(await h.status(other)).toBe(
			"skipped: the task belongs to someone else",
		);
		expect(h.runtime.turns).toHaveLength(before);
	});

	test("a precheck runs only for a conversation that may run, and its note stays in the status", async () => {
		const h = await boot();
		const begun = await h.begin();
		let checks = 0;
		h.host.context.services.get(PRECHECKS).register({
			name: "numbers",
			description: "Whether the numbers changed.",
			run: async () => {
				checks += 1;
				return { wake: false, note: "nothing new" };
			},
		});
		const { id: schedule } = await h.store(begun.channel, {
			precheck: "numbers",
		});
		const before = h.runtime.turns.length;
		await h.tick();
		expect(await h.status(schedule)).toBe("skipped by precheck (nothing new)");
		expect(checks).toBe(1);
		await reassign(h, begun);
		const { id: later } = await h.store(begun.channel, { precheck: "numbers" });
		await h.tick();
		expect(await h.status(later)).toBe("skipped: the task was reassigned");
		expect(checks).toBe(1);
		expect(h.runtime.turns).toHaveLength(before);
	});

	test("a delegated report of a task that was reassigned reaches nobody", async () => {
		const h = await boot();
		const begun = await h.begin();
		const found = Promise.withResolvers<string>();
		const worker = spyOn(WebResearchWorker.prototype, "run").mockImplementation(
			() => found.promise,
		);
		try {
			await h.during(begun.id, "delegate_task", {
				title: "Look it up",
				task: "Find the number.",
			});
			await reassign(h, begun);
			const before = h.runtime.turns.length;
			found.resolve("The source says 42.");
			const delegator = h.host.context.services.get(DELEGATION);
			if (!("idle" in delegator) || typeof delegator.idle !== "function")
				throw new Error("not the built-in delegator");
			await delegator.idle();
			expect(h.runtime.turns).toHaveLength(before);
		} finally {
			worker.mockRestore();
		}
	});
});
