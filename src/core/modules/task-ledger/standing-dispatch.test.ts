import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { SQL } from "bun";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { schedulerPlugin } from "../../builtin/modules.ts";
import { TASK_LEDGER } from "../../builtin/task-ledger.ts";
import { zonedInstant } from "../../kernel/time.ts";
import { BACKGROUND_TURNS, SCHEDULES } from "../../plugin-api/services.ts";
import { ServiceRegistry } from "../../registry/services.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { describeDb, requireDatabase } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { Recurrence } from "../schedules/recurrence.ts";
import { Scheduler } from "../schedules/scheduler.ts";
import type { TaskSummary } from "./ledger.ts";
import { ledgerService } from "./service.ts";

const once = { kind: "once", date: "2099-05-01", time: "12:00" } as const;
const daily = {
	kind: "every",
	startDate: once.date,
	time: once.time,
	everyDays: 1,
} as const;
const document = "Check the new numbers. Wait for approval before sending.";
const hosts: Awaited<ReturnType<typeof draftHost>>[] = [];
function must<T>(value: T | undefined): T {
	if (!value) throw new Error("missing receipt");
	return value;
}
async function shutdown() {
	for (const h of hosts.splice(0)) await h.stop();
}

// Replace only the interval. Capture the scheduler the built-in plugin actually
// composed, not a test runner wired directly to the ledger.
async function boot(team: string = crypto.randomUUID(), campaigns = true) {
	let clock: Scheduler | undefined;
	const start = spyOn(Scheduler.prototype, "start").mockImplementation(
		function (this: Scheduler) {
			clock = this;
		},
	);
	try {
		const h = await draftHost(team, { campaigns });
		hosts.push(h);
		return { ...h, clock: must<Scheduler>(clock) };
	} finally {
		start.mockRestore();
	}
}
type Host = Awaited<ReturnType<typeof boot>>;
// One Roundtable process permits a single agent server. A competing scheduler
// has a different connection pool and ledger (no shared claims or leases).
async function competitor(h: Host, pool: SQL) {
	const { ledger } = ledgerService(pool, {
		server: h.server,
		identity: h.identity,
		campaigns: true,
	});
	const plugin = schedulerPlugin();
	const registry = new ServiceRegistry([plugin]);
	registry.preset(TASK_LEDGER, ledger);
	const context = h.host.context;
	registry.preset(SCHEDULES, context.services.get(SCHEDULES));
	registry.preset(BACKGROUND_TURNS, context.services.get(BACKGROUND_TURNS));
	const contribution = await plugin.setup({
		...context,
		services: registry.forPlugin(plugin),
	});
	let clock: Scheduler | undefined;
	const start = spyOn(Scheduler.prototype, "start").mockImplementation(
		function (this: Scheduler) {
			clock = this;
		},
	);
	try {
		await contribution.services?.[0]?.start?.();
		return { clock: must<Scheduler>(clock), book: ledger.forOwner(h.speaker) };
	} finally {
		start.mockRestore();
	}
}
async function tick(
	hosts: Pick<Host, "clock">[],
	date = once.date as string,
	time = once.time as string,
) {
	setSystemTime(zonedInstant(date, time));
	try {
		await Promise.all(hosts.map(({ clock }) => clock.tick()));
		await Promise.all(hosts.map(({ clock }) => clock.idle()));
	} finally {
		setSystemTime();
	}
}
async function confirm(
	h: Host,
	task: TaskSummary,
	schedules: Recurrence[],
	source: string | null = null,
) {
	const request = must(
		await h.book.requestStanding?.({
			taskId: task.id,
			requestId: crypto.randomUUID(),
		}),
	);
	const input = {
		id: request.id,
		version: request.version,
		taskId: task.id,
		taskVersion: task.version,
		source,
		document,
		assignee: "scout",
		schedules,
	};
	const before = h.runtime.turns.length;
	const saved = await h.book.confirmStanding?.(input);
	expect(saved?.status).toBe("confirmed");
	expect(await h.book.confirmStanding?.(input)).toEqual(saved);
	expect(h.runtime.turns).toHaveLength(before);
	return { input, task: must(await h.book.get(task.id)) };
}

describeDb("standing dispatch on the host scheduler", () => {
	afterEach(shutdown);
	test("one shot sends only the confirmed document through a guarded unattended task turn, stores its answer and never replays", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const draft = await h.book.create({
			work: { source: "private link" },
			title: "hidden title",
			description: "old draft",
		});
		const { input, task } = await confirm(h, draft, [once]);
		await h.book.change(task, {
			kind: "edit",
			title: "hidden",
			description: "unconfirmed",
		});
		await tick([h], once.date, "11:59");
		expect(h.runtime.turns).toHaveLength(0);
		await tick([h]);
		expect(h.runtime.turns).toHaveLength(1);
		const turn = must(h.runtime.turns[0]);
		const id = must(turn.agent?.task?.conversationId);
		expect(turn).toMatchObject({
			channel: `agenttask:${id}`,
			agent: { name: "scout", task: { taskId: task.id } },
			speaker: { principalId: team },
			text: taskHandoffText(document),
			provenance: "handoff",
			unattended: true,
		});
		for (const flag of [turn.byMessage, turn.interactive, turn.confirmed])
			expect(flag).not.toBe(true);
		expect(await h.book.campaign?.(id)).toMatchObject({
			brief: {
				title: "",
				description: document,
				handoff: "",
				version: task.version,
			},
			opening: { role: "handoff", text: document },
		});
		expect(
			(await h.book.history(id))?.messages.map(({ role, text }) => [
				role,
				text,
			]),
		).toEqual([
			["handoff", document],
			["assistant", "scout ok"],
		]);
		expect(await h.book.statusCards()).toMatchObject([
			{ conversationId: id, status: "idle" },
		]);
		await shutdown();
		const next = await boot(team);
		await next.book.confirmStanding?.(input);
		await tick([next]);
		expect(next.runtime.turns).toHaveLength(0);
		expect((await next.book.get(task.id))?.sessions).toHaveLength(1);
	}, 20_000);

	test("two hosts and simultaneous timings share the carried board but never the outing; recurring runs skip misses", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const task = await h.book.change(
			await h.book.create({ assignee: "scout" }),
			{ kind: "newSession" },
		);
		const source = must(task.sessions[0]).conversationId;
		await (await h.open(source)).run("first job");
		const item = must(
			await h.book.createTodo?.({
				conversationId: source,
				title: "Check source",
				assignee: "scout",
			}),
		);
		await confirm(h, task, [once, once, daily], source);
		await using pool = new SQL(requireDatabase());
		const peer = await competitor(h, pool);
		const seen: string[] = [];
		h.runtime.during = async ({ agent, channel, speaker }) => {
			const conversationId = must(agent?.task?.conversationId);
			const view = h.ledger.forTurn({ agent, channel, speaker });
			const page = await view.listTodosPage?.({ conversationId, limit: 2 });
			if (page?.todos[0]?.id === item.id) seen.push(conversationId);
		};
		await tick([h, peer]);
		expect(seen).toHaveLength(3);
		await tick([peer, h]);
		await tick([h, peer], "2099-05-02");
		expect(seen).toHaveLength(4);
		await tick([h, peer], "2099-05-05");
		expect(seen).toHaveLength(4);
		await tick([h, peer], "2099-05-06");
		expect(new Set(seen).size).toBe(5);
		expect(await h.book.list()).toHaveLength(1);
		expect((await h.book.get(task.id))?.sessions).toHaveLength(6);
		for (const id of seen)
			expect((await peer.book.campaign?.(id))?.brief.description).toBe(
				document,
			);
	}, 20_000);

	test("old room delivery stays separate even on the same tick", async () => {
		const h = await boot();
		const { task } = await confirm(
			h,
			await h.book.create({ assignee: "scout" }),
			[once],
		);
		const room = agentRoomKey("app", "scout");
		const store = h.host.context.services.get(SCHEDULES);
		for (const title of ["daily", "weekly"])
			await store.create({
				channel: room,
				target: PERSONAL_TARGET.name,
				title,
				prompt: title,
				recurrence: once,
				nextRun: zonedInstant(once.date, once.time),
				createdById: h.speaker.principalId,
				createdByName: "Ada",
				createdTier: "owner",
			});
		await tick([h]);
		expect(h.runtime.turns.filter((t) => t.channel === room)).toHaveLength(2);
		expect(
			h.runtime.turns.filter((t) => t.agent?.task?.taskId === task.id),
		).toHaveLength(1);
		expect(await h.book.list()).toHaveLength(1);
	});
});
