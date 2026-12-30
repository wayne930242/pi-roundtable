import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { TurnRequest } from "../../domain/ports.ts";
import { isCheckChannel } from "../../domain/task-channel.ts";
import { bindTodoRuntime } from "../../domain/todo-runtime.ts";
import { silentLogger } from "../../kernel/log.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	disposeRunnerHosts,
	offered,
	runnerHost,
} from "../../testing/fixtures/runner-host.ts";
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";
import type { StandingRecurrence } from "../schedules/recurrence.ts";
import type { TaskSummary } from "./ledger.ts";
import { ledgerService } from "./service.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
type Submit = (args: Record<string, unknown>) => Promise<{
	isError?: boolean;
	text: string;
}>;
const hosts: Host[] = [];
const conflict = { code: "conflict" };
const words = {
	title: "Year-end survey",
	description: "Draft the questions for the year-end survey",
};
const findings = {
	duplicateCheck: "Nothing alike among 3 tasks",
	document: "Draft ten questions. Deliver a list.",
};
const weekly: StandingRecurrence = {
	kind: "weekly",
	time: "09:00",
	weekdays: ["mon", "thu"],
};

async function boot(
	team: string = crypto.randomUUID(),
	reviewNewTasks = true,
	during?: (request: TurnRequest) => unknown,
) {
	const h = await draftHost(team, {
		campaigns: true,
		reviewNewTasks,
		checks: true,
	});
	if (during) h.runtime.during = during;
	hosts.push(h);
	return h;
}
afterEach(async () => {
	for (const h of hosts.splice(0)) await h.stop();
});

const checks = (h: Host) =>
	h.runtime.turns.filter((turn) => isCheckChannel(turn.channel));
const work = (h: Host) =>
	h.runtime.turns.filter((turn) => turn.agent?.name === "scout");

/** The tool as the session of this very turn has it. */
async function toolOf(h: Host, { channel }: TurnRequest): Promise<Submit> {
	const context = h.host.sessionContext({
		session: channel,
		home: channel,
		name: "guide",
	});
	context.speaker = () => h.speaker;
	context.provenance = () => "handoff";
	const entry = h.host.context
		.sessions()
		.plan.tools.find((tool) => tool.name === "tool:task_check");
	const factory = entry?.snapshot().factory(context);
	if (!factory) throw new Error("the check has no tool");
	const tool = toolNamed(await registeredTools(factory), "task_check");
	return async (args) => {
		const { isError, content } = await tool.execute("check", args, undefined);
		return {
			...(isError && { isError }),
			text: content.map((part) => ("text" in part ? part.text : "")).join(""),
		};
	};
}
/** Has the coordinator leave these findings on every check. */
function submits(h: Host, extra: Record<string, unknown> = {}) {
	h.runtime.during = async (request) => {
		if (!isCheckChannel(request.channel)) return;
		const run = await toolOf(h, request);
		const result = await run({ action: "submit", ...findings, ...extra });
		if (result.isError) throw new Error(result.text);
	};
}
async function until<T>(read: () => Promise<T | undefined | false>) {
	for (let left = 300; left > 0; left--) {
		const value = await read();
		if (value) return value;
		await Bun.sleep(10);
	}
	throw new Error("timed out");
}
const reach = (
	h: Host,
	id: string,
	state: NonNullable<TaskSummary["check"]>["state"],
) =>
	until(async () => {
		const task = await h.book.get(id);
		return task?.check?.state === state && { ...task, check: task.check };
	});
function owner(h: Host, taskId: string) {
	const mine = h.book.ownerCheck?.({
		taskId,
		checkSession: async () => true,
		veto: () => false,
	});
	if (!mine) throw new Error("no owner checks");
	return mine;
}
const request = () => ({
	requestId: crypto.randomUUID(),
	recheck: async () => {},
	veto: () => false,
});
async function reviewed(h: Host, assignee: string | null = "scout") {
	const { id } = await h.book.create({ ...words, assignee });
	return reach(h, id, "reviewed");
}
const decision = (
	task: Awaited<ReturnType<typeof reviewed>>,
	assignee: string | null = "scout",
) => ({
	id: task.check.id,
	version: task.check.version,
	taskVersion: task.version,
	title: task.title,
	document: "Draft twelve questions.",
	assignee,
});

describeDb("the coordinator looks at a requested task", () => {
	test("a one-off wakes it once with the owner's words and knight, and starts nobody", async () => {
		const h = await boot();
		const gate = Promise.withResolvers<void>();
		h.runtime.during = async (turn) => {
			await gate.promise;
			await (await toolOf(h, turn))({ action: "submit", ...findings });
		};
		const made = await h.book.create({ ...words, assignee: "scout" });
		expect(made.check).toMatchObject({ state: "checking", fresh: true });
		await until(async () => checks(h).length);
		const draft = await h.book.get(made.id);
		if (!draft) throw new Error("no task");
		await expect(h.book.startDraft(draft, request())).rejects.toMatchObject(
			conflict,
		);
		gate.resolve();
		const task = await reach(h, made.id, "reviewed");
		expect(task.check.review).toEqual({
			agent: "guide",
			taskVersion: made.version,
			...findings,
		});
		// Before the owner confirmed, findings are no permission either.
		await expect(h.book.startDraft(task, request())).rejects.toMatchObject(
			conflict,
		);
		const [turn, ...more] = checks(h);
		expect(more).toEqual([]);
		expect(work(h)).toEqual([]);
		expect(turn?.text).toContain(words.description);
		expect(turn?.text).toContain('"knight":"scout"');
		expect(turn).toMatchObject({
			provenance: "handoff",
			agent: { name: "guide" },
			selection: { groups: [], tools: ["task_check"] },
		});
		if (!turn) throw new Error("no turn");
		expect(h.runtime.deleted).toContain(turn.channel);
	});

	test("confirming and starting twice runs one conversation; keeping starts none and needs no second look", async () => {
		const h = await boot();
		submits(h);
		const task = await reviewed(h);
		const input = decision(task);
		const saved = await owner(h, task.id).confirm(input);
		expect(saved).toMatchObject({
			description: "Draft twelve questions.",
			assignee: "scout",
			sessions: [],
		});
		expect(saved).not.toHaveProperty("check");
		expect(work(h)).toEqual([]);
		// The same press again after a lost answer changes nothing; another decision is refused.
		expect(await owner(h, task.id).confirm(input)).toEqual(saved);
		await expect(
			owner(h, task.id).confirm({ ...input, document: "Other" }),
		).rejects.toMatchObject(conflict);
		const starts = await Promise.allSettled([
			h.book.startDraft(saved, request()),
			h.book.startDraft(saved, request()),
		]);
		expect(starts.filter((one) => one.status === "fulfilled")).toHaveLength(1);
		expect(work(h)).toHaveLength(1);
		expect(work(h)[0]?.text).toContain("Draft twelve questions.");
		expect((await h.book.get(task.id))?.sessions).toHaveLength(1);

		const kept = await reviewed(h, null);
		const later = await owner(h, kept.id).confirm(decision(kept, null));
		expect(later).toMatchObject({ assignee: null, sessions: [] });
		const given = await h.book.change(later, {
			kind: "assign",
			agent: "scout",
		});
		expect(await h.book.startDraft(given, request())).toMatchObject({
			status: "answered",
		});
		expect(checks(h)).toHaveLength(2);
	});

	test("a standing task keeps the owner's knight and times, and its confirmation arms them", async () => {
		const h = await boot();
		h.runtime.during = async (turn) => {
			if (!isCheckChannel(turn.channel)) return;
			const run = await toolOf(h, turn);
			const other = { ...findings, assignee: "guide", schedules: [weekly] };
			expect(await run({ action: "submit", ...other })).toMatchObject({
				isError: true,
				text: expect.stringContaining("reason"),
			});
			await run({ action: "submit", ...other, reason: "Guide knows it" });
		};
		const made = await h.book.create({
			...words,
			assignee: "scout",
			schedules: [weekly],
		});
		expect(made).toMatchObject({ standingPending: true, assignee: "scout" });
		const task = await reach(h, made.id, "reviewed");
		const { request: id = "" } = task.check;
		expect(task.check).toMatchObject({
			schedules: [weekly],
			reason: "Guide knows it",
		});
		const pending = await h.book.standingRequest?.(id);
		expect(pending).toMatchObject({
			version: 2,
			review: { ...findings, assignee: "guide", schedules: [weekly] },
		});
		await h.book.confirmStanding?.({
			id,
			version: 2,
			taskId: task.id,
			taskVersion: task.version,
			source: null,
			document: findings.document,
			assignee: "scout",
			schedules: [weekly],
		});
		const saved = await h.book.get(task.id);
		expect(saved).toMatchObject({ standing: true, assignee: "scout" });
		expect(saved?.nextRun).toBeInstanceOf(Date);
		expect(saved).not.toHaveProperty("check");
		expect(checks(h)).toHaveLength(1);
	});

	test("a request to make an existing task standing wakes it too, on a host that checks no new tasks", async () => {
		const h = await boot(undefined, false);
		submits(h);
		const task = await h.book.create({ title: "Audit", assignee: "scout" });
		expect(task).not.toHaveProperty("check");
		await expect(
			h.book.create({ ...words, schedules: [weekly] }),
		).rejects.toMatchObject({ code: "invalid" });
		const key = { taskId: task.id, requestId: crypto.randomUUID() };
		const pending = await h.book.requestStanding?.(key);
		const seen = await reach(h, task.id, "reviewed");
		expect(seen.check).toMatchObject({ request: pending?.id, fresh: false });
		await h.book.requestStanding?.(key);
		await Bun.sleep(50);
		expect(checks(h)).toHaveLength(1);
		// Cancelling the request leaves the task that was there before it.
		await h.book.dismissStanding?.(
			{ id: seen.check.request ?? "", version: 2 },
			"cancel",
		);
		expect(await h.book.get(task.id)).toMatchObject({ status: "open" });
	});

	test("a restart takes up what was left, and repeats nothing that is done", async () => {
		const team = crypto.randomUUID();
		const first = await boot(team);
		const never = Promise.withResolvers<void>();
		first.runtime.during = () => never.promise;
		const { id } = await first.book.create(words);
		await until(async () => checks(first).length);
		await first.stop();
		hosts.splice(0);
		const second = await boot(team);
		submits(second);
		// The turn of the second host may have begun before it was told what to submit.
		await until(async () => {
			const check = (await second.book.get(id))?.check;
			if (check?.state === "failed") await owner(second, id).retry(check);
			return check?.state === "reviewed";
		});
		expect(checks(second).length).toBeGreaterThan(0);
		await second.stop();
		hosts.splice(0);
		const third = await boot(team);
		await Bun.sleep(100);
		expect(checks(third)).toEqual([]);
		expect((await third.book.get(id))?.check?.state).toBe("reviewed");
		never.resolve();
	}, 30_000);

	test("a check another process holds is left alone until its lease runs out", async () => {
		const h = await boot();
		const { id } = await h.book.create(words);
		const failed = await reach(h, id, "failed");
		await h.sql`UPDATE ledger_task_checks SET state='running', failure=NULL, lease=${crypto.randomUUID()},
			lease_until=now()+interval '1 minute' WHERE id=${failed.check.id}`;
		submits(h);
		const other = await reviewed(h);
		expect((await h.book.get(id))?.check?.state).toBe("checking");
		expect(checks(h)).toHaveLength(2);
		await h.sql`UPDATE ledger_task_checks SET lease_until=now()-interval '1 second' WHERE id=${failed.check.id}`;
		// Whatever is asked next finds it.
		await owner(h, other.id).cancel(other.check);
		await reviewed(h);
		await reach(h, id, "reviewed");
		expect(checks(h)).toHaveLength(4);
	});

	test("checks that cannot be looked at keep nobody else waiting", async () => {
		const h = await boot();
		// Two of a person who is no owner any more, and two whose look fails each time.
		const former = crypto.randomUUID();
		const failing = crypto.randomUUID();
		const ids = [];
		for (const other of [former, former, failing, failing]) {
			const { id } = await h.book.create(words);
			await reach(h, id, "failed");
			ids.push({ id, other });
		}
		for (const other of [former, failing]) {
			await h.sql`INSERT INTO principals (id, display_name, disabled_at)
				VALUES (${other}, 'Other', ${other === former ? new Date() : null})`;
			await h.sql`INSERT INTO principal_roles (principal_id, role, source) VALUES (${other}, 'owner', 'cli')`;
		}
		for (const { id, other } of ids)
			await h.sql.begin(async (tx) => {
				await tx`UPDATE ledger_tasks SET owner_id=${other} WHERE id=${id}`;
				await tx`UPDATE ledger_events SET owner_id=${other} WHERE task_id=${id}`;
				await tx`UPDATE ledger_task_checks SET owner_id=${other}, state='queued', failure=NULL WHERE task_id=${id}`;
			});
		await h.sql`CREATE FUNCTION refuse_check() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`;
		await h.sql.unsafe(`CREATE TRIGGER refuse_check BEFORE UPDATE ON ledger_task_checks
			FOR EACH ROW WHEN (OLD.owner_id='${failing}') EXECUTE FUNCTION refuse_check()`);
		try {
			submits(h);
			expect((await reviewed(h)).check.review).toMatchObject(findings);
			expect((await reviewed(h)).check.review).toMatchObject(findings);
		} finally {
			await h.sql`DROP TRIGGER refuse_check ON ledger_task_checks`;
			await h.sql`DROP FUNCTION refuse_check()`;
			// Tests share the database: one more owner there changes what another test's rooms show.
			for (const other of [former, failing])
				await h.sql`DELETE FROM principal_roles WHERE principal_id=${other}`;
		}
	}, 30_000);

	test("a standing request dropped while another process looks at it can be opened again", async () => {
		const h = await boot();
		const { id } = await h.book.create({ ...words, schedules: [weekly] });
		const { check } = await reach(h, id, "failed");
		await h.sql`UPDATE ledger_task_checks SET state='running', failure=NULL, lease=${crypto.randomUUID()},
			lease_until=now()+interval '1 minute' WHERE id=${check.id}`;
		await h.book.dismissStanding?.(
			{ id: check.request ?? "", version: 1 },
			"cancel",
		);
		const [row] =
			await h.sql`SELECT state, lease FROM ledger_task_checks WHERE id=${check.id}`;
		expect(row).toEqual({ state: "cancelled", lease: null });
		const gone = await h.book.get(id);
		if (!gone) throw new Error("no task");
		expect(gone.status).toBe("archived");
		submits(h);
		await h.book.change(gone, { kind: "reopen" });
		expect((await reach(h, id, "reviewed")).check).toMatchObject({
			fresh: true,
		});
	});

	test("cancelling ends the turn, takes no findings after it, and a reopened task is looked at again", async () => {
		const h = await boot();
		const gate = Promise.withResolvers<void>();
		const late = Promise.withResolvers<Awaited<ReturnType<Submit>>>();
		h.runtime.during = async (turn) => {
			const run = await toolOf(h, turn);
			await gate.promise;
			late.resolve(await run({ action: "submit", ...findings }));
		};
		const { id } = await h.book.create({ ...words, assignee: "scout" });
		const [turn] = await until(async () => checks(h).length > 0 && checks(h));
		const waiting = await reach(h, id, "checking");
		const gone = await owner(h, id).cancel(waiting.check);
		expect(gone.status).toBe("archived");
		if (!turn) throw new Error("no turn");
		expect(h.runtime.stops).toContain(turn.channel);
		gate.resolve();
		expect(await late.promise).toMatchObject({ isError: true });
		expect(await owner(h, id).cancel(waiting.check)).toEqual(gone);
		await Bun.sleep(50);
		expect(checks(h)).toHaveLength(1);

		submits(h);
		const again = await h.book.change(gone, { kind: "reopen" });
		expect(again.check).toMatchObject({ state: "checking", fresh: true });
		await reach(h, id, "reviewed");
		expect(checks(h)).toHaveLength(2);
	});

	test("a turn without findings and a coordinator that is gone are told, and can be tried again", async () => {
		const h = await boot();
		const { id } = await h.book.create(words);
		const failed = await reach(h, id, "failed");
		expect(failed.check.failure).toBe("unfinished");
		expect(checks(h)).toHaveLength(1);
		const { coordinator } = h.server.team;
		h.server.team.coordinator = () => undefined;
		try {
			await owner(h, id).retry(failed.check);
			const missing = await until(async () => {
				const check = (await h.book.get(id))?.check;
				return check?.failure === "unavailable" && check;
			});
			expect(checks(h)).toHaveLength(1);
			// A press on the page as it was before is not another try.
			await expect(
				owner(h, id).retry({ ...missing, version: 1 }),
			).rejects.toMatchObject(conflict);
			h.server.team.coordinator = coordinator;
			submits(h);
			await owner(h, id).retry(missing);
			await reach(h, id, "reviewed");
		} finally {
			h.server.team.coordinator = coordinator;
		}
	});

	test("only its own turn has the tool, which reads tasks and refuses findings about older words", async () => {
		const h = await boot();
		let kept: Submit | undefined;
		h.runtime.during = async (turn) => {
			if (!isCheckChannel(turn.channel)) return;
			const run = await toolOf(h, turn);
			kept = run;
			const id = JSON.parse(turn.text.split("\n").at(-1) ?? "").taskId;
			const found = await run({ action: "search", query: "survey" });
			expect(found.text).toContain(id);
			const task = await h.book.get(id);
			if (!task) throw new Error("no task");
			await h.book.change(task, {
				kind: "edit",
				title: task.title,
				description: "Other words",
			});
			expect(await run({ action: "submit", ...findings })).toMatchObject({
				isError: true,
				text: expect.stringContaining("changed"),
			});
			expect((await run({ action: "get", id })).text).toContain("Other words");
			expect(
				await run({ action: "submit", ...findings, schedules: [weekly] }),
			).toMatchObject({ isError: true });
			expect(
				(await run({ action: "submit", ...findings })).isError,
			).toBeUndefined();
			// The channel is no key to the owner's book.
			const { speaker, channel, agent } = turn;
			await expect(
				h.ledger.forTurn({ speaker, channel, agent }).list(),
			).rejects.toMatchObject({ code: "denied" });
		};
		const task = await reviewed(h);
		const [turn] = checks(h);
		if (!turn) throw new Error("no turn");
		await expect(toolOf(h, turn)).rejects.toThrow("no tool");
		expect(await kept?.({ action: "get", id: task.id })).toMatchObject({
			isError: true,
		});
		await expect(
			owner(h, task.id).confirm({ ...decision(task), taskVersion: 1 }),
		).rejects.toMatchObject(conflict);
		const guarded = h.book.ownerCheck?.({
			taskId: task.id,
			checkSession: async () => false,
			veto: () => false,
		});
		await expect(guarded?.confirm(decision(task))).rejects.toMatchObject({
			code: "denied",
		});
		expect((await h.book.get(task.id))?.check?.state).toBe("reviewed");
	});

	test("a real runtime offers the check's tool and no other", async () => {
		const h = await boot(undefined, false);
		const requests: TranscriptContext[] = [];
		const { runtime } = h.server;
		let real = runtime;
		const later: typeof runtime = Object.assign(Object.create(runtime), {
			runTurn: (turn: TurnRequest) => real.runTurn(turn),
			stop: () => false,
			deleteConversation: async () => {},
		});
		bindTodoRuntime(later);
		const { ledger, checks, checkTool } = ledgerService(h.sql, {
			identity: h.identity,
			server: { ...h.server, team: h.server.team, runtime: later },
			campaigns: true,
			reviewNewTasks: true,
		});
		const service = checks(silentLogger());
		try {
			real = await runnerHost({
				agentTools: "full",
				sessionTools: [checkTool],
				steps: [
					(context: TranscriptContext) => {
						requests.push(context);
						return fauxAssistantMessage(
							fauxToolCall("task_check", { action: "submit", ...findings }),
							{ stopReason: "toolUse" },
						);
					},
					fauxAssistantMessage("done"),
				],
			});
			await service.start?.();
			const { id } = await ledger.forOwner(h.speaker).create(words);
			const task = await reach(h, id, "reviewed");
			expect(task.check.review).toMatchObject(findings);
			const [input] = requests;
			if (!input) throw new Error("no model input");
			expect(offered(input)).toEqual(["task_check"]);
		} finally {
			await service.stop?.();
			disposeRunnerHosts();
		}
	}, 20_000);
});
