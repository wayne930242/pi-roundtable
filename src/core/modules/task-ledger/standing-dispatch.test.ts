import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { SQL } from "bun";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { schedulerPlugin } from "../../builtin/modules.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { setTimeZone, timeZone, zonedInstant } from "../../kernel/time.ts";
import { BACKGROUND_TURNS, SCHEDULES } from "../../plugin-api/services.ts";
import { ServiceRegistry } from "../../registry/services.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { describeDb, requireDatabase } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	nextStandingRun,
	type Recurrence,
	type StandingRecurrence,
	type Weekday,
} from "../schedules/recurrence.ts";
import { Scheduler } from "../schedules/scheduler.ts";
import type { TaskSummary } from "./ledger.ts";
import { ledgerService } from "./service.ts";
import { campaignTurn } from "./turn-requests.ts";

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
		return {
			clock: must<Scheduler>(clock),
			ledger,
			book: ledger.forOwner(h.speaker),
		};
	} finally {
		start.mockRestore();
	}
}
async function tick(
	hosts: Pick<Host, "clock">[],
	date: string | Date = once.date,
	time: string = once.time,
) {
	setSystemTime(typeof date === "string" ? zonedInstant(date, time) : date);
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
	schedules: StandingRecurrence[],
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

test("last weekday uses the local calendar, strict cutoff and existing DST gap/fold rules", () => {
	function next(weekday: Weekday, time: string, zone: string, after: string) {
		return nextStandingRun(
			{ kind: "monthly-last-weekday", weekday, time },
			new Date(after),
			zone,
		);
	}
	expect(
		next("thu", "16:00", "Asia/Taipei", "2024-02-29T07:59:59.999Z"),
	).toEqual(new Date("2024-02-29T08:00Z"));
	expect(next("thu", "16:00", "Asia/Taipei", "2024-02-29T08:00Z")).toEqual(
		new Date("2024-03-28T08:00Z"),
	);
	expect(
		next("sun", "23:30", "America/Los_Angeles", "2024-01-01T07:00Z"),
	).toEqual(new Date("2024-01-01T07:30Z"));
	expect(
		next("sun", "23:30", "America/Los_Angeles", "2024-01-01T07:30Z"),
	).toEqual(new Date("2024-01-29T07:30Z"));
	expect(next("sun", "02:30", "Europe/Berlin", "2024-03-01T00:00Z")).toEqual(
		new Date("2024-03-31T01:30Z"),
	);
	expect(next("sun", "02:30", "Europe/Berlin", "2024-10-01T00:00Z")).toEqual(
		new Date("2024-10-27T00:30Z"),
	);
	expect(next("sun", "02:30", "Europe/Berlin", "2024-10-27T00:30Z")).toEqual(
		new Date("2024-11-24T01:30Z"),
	);
});

describeDb("standing dispatch on the host scheduler", () => {
	afterEach(shutdown);
	test("the winning scheduler advances from the fifth to the fourth Friday in the confirmed zone", async () => {
		const h = await boot();
		const zone = timeZone();
		const pool = new SQL(requireDatabase());
		try {
			const other = await competitor(h, pool);
			setTimeZone("America/New_York");
			setSystemTime(new Date("2024-03-01T00:00Z"));
			const { task, input } = await confirm(
				h,
				await h.book.create({ assignee: "scout" }),
				[{ kind: "monthly-last-weekday", weekday: "fri", time: "16:00" }],
			);
			const live = async () => (await h.book.standingSchedules?.(task.id))?.[0];
			expect((await live())?.nextRun).toEqual(new Date("2024-03-29T20:00Z"));
			setTimeZone("UTC");
			await tick([h, other], new Date("2024-03-29T20:00Z"));
			expect(h.runtime.turns).toHaveLength(1);
			await h.book.confirmStanding?.(input);
			expect((await live())?.nextRun).toEqual(new Date("2024-04-26T20:00Z"));
			await h.book.changeStandingSchedule?.(task.id, 0, "pause");
			await tick([h], new Date("2024-04-26T20:00Z"));
			expect(h.runtime.turns).toHaveLength(1);
		} finally {
			setSystemTime();
			setTimeZone(zone);
			await pool.close();
		}
	});
	test("an explicit owner repeat of a closed scheduled draft needs no manual start and preserves its confirmed brief", async () => {
		const h = await boot();
		const draft = await h.book.create({
			work: {},
			description: "not the confirmed document",
		});
		const { task } = await confirm(h, draft, [once]);
		h.runtime.during = async ({ agent, channel, speaker }) => {
			await h.ledger
				.forTurn({ agent, channel, speaker })
				.closeCampaign?.({ result: "done", evidence: "table", unfinished: [] });
		};
		await tick([h]);
		h.runtime.during = undefined;
		const live = must(await h.book.get(task.id));
		const from = must(live.sessions[0]).conversationId;
		expect(live.work).toEqual({});
		expect(await h.book.closing?.(task.id, from)).toMatchObject({
			result: "done",
		});
		const again = must(
			await h.book.startCampaign?.(live, {
				requestId: crypto.randomUUID(),
				recheck: async () => {},
				veto: () => false,
				from,
				text: "recalculate",
			}),
		);
		expect(again.status).toBe("answered");
		expect(await h.book.campaign?.(again.session.conversationId)).toMatchObject(
			{
				brief: { version: task.version, description: document },
				opening: { role: "user", text: "recalculate" },
			},
		);
		expect((await h.book.get(task.id))?.work).toEqual({});
	}, 20000);
	test("one shot sends only the confirmed document through a guarded unattended task turn, stores its answer and never replays", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const draft = await h.book.create({
			work: { source: "private link" },
			title: "hidden title",
			description: "old draft",
		});
		const { input, task } = await confirm(h, draft, [once]);
		const nextRun = zonedInstant(once.date, once.time);
		expect(task).toMatchObject({ nextRun, nextRunZone: timeZone() });
		await h.book.change(task, {
			kind: "edit",
			title: "hidden",
			description: "unconfirmed",
		});
		let workerBrief: TaskSummary | undefined;
		h.runtime.during = async ({ agent, channel, speaker }) => {
			workerBrief = await h.ledger
				.forTurn({ agent, channel, speaker })
				.get(task.id);
		};
		await tick([h], once.date, "11:59");
		expect(h.runtime.turns).toHaveLength(0);
		await tick([h]);
		expect(h.runtime.turns).toHaveLength(1);
		expect(workerBrief).toMatchObject({
			title: "",
			description: document,
			handoff: "",
		});
		expect(workerBrief?.nextRun).toBeUndefined();
		expect(workerBrief?.work).toBeUndefined();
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
		expect((await next.book.get(task.id))?.nextRun).toBeNull();
		expect((await next.book.list())[0]).toMatchObject({
			standing: true,
			nextRun: null,
		});
		expect(await next.book.standingSchedules?.(task.id)).toEqual([
			{
				slot: 0,
				campaignNumber: 1,
				nextRun: null,
				paused: false,
				recurrence: once,
				timeZone: timeZone(),
			},
		]);
		const item = must(
			await next.book.createTodo?.({
				conversationId: id,
				title: "manual check",
				assignee: "scout",
			}),
		);
		expect((await (await next.open(id)).run("continue")).ok).toBe(true);
		expect(
			(await next.book.listStandingTodosPage?.({ taskId: task.id, limit: 5 }))
				?.todos,
		).toEqual([item]);
		expect(await next.book.campaign?.(id)).toMatchObject({
			opening: { text: document },
		});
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
			const ledger =
				campaignTurn.getStore()?.ledger === peer.ledger
					? peer.ledger
					: h.ledger;
			const view = ledger.forTurn({ agent, channel, speaker });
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

	for (const last of ["pause", "remove"] as const) {
		test(`last ${last} keeps the board and manual continuation; retries do not re-arm timings`, async () => {
			const h = await boot();
			const task = await h.book.create({
				work: {},
				assignee: "scout",
				description: "temporary",
			});
			const submit = () => ({
				requestId: crypto.randomUUID(),
				recheck: async () => {},
				veto: () => false,
			});
			const { conversationId } = (await h.book.startDraft(task, submit()))
				.session;
			const item = must(
				await h.book.createTodo?.({
					conversationId,
					title: "awaiting figures",
					assignee: "scout",
				}),
			);
			const work = must(
				await h.book.reportTodo?.(item, {
					status: "waiting",
					who: "Ada",
					what: "source",
				}),
			);
			const { input } = await confirm(
				h,
				must(await h.book.get(task.id)),
				[once, { ...daily, time: "15:00" }],
				conversationId,
			);
			const home = agentRoomKey("app", "guide");
			const coordinator = h.ledger.forTurn({
				speaker: h.speaker,
				channel: home,
				agent: { name: "guide", home, session: home },
			});
			await expect(
				coordinator.changeStandingSchedule?.(task.id, 0, last),
			).rejects.toMatchObject({ code: "denied" });
			await expect(
				coordinator.standingSchedules?.(task.id),
			).rejects.toMatchObject({ code: "denied" });
			expect((await coordinator.get(task.id))?.nextRun).toBeUndefined();
			await h.book.changeStandingSchedule?.(task.id, 0, "remove");
			expect((await h.book.get(task.id))?.nextRun).toEqual(
				zonedInstant(once.date, "15:00"),
			);
			const remaining = {
				slot: 1,
				recurrence: { ...daily, time: "15:00" },
				timeZone: timeZone(),
			};
			expect(await h.book.standingSchedules?.(task.id)).toEqual([
				{
					...remaining,
					paused: false,
					nextRun: zonedInstant(once.date, "15:00"),
				},
			]);
			await h.book.changeStandingSchedule?.(task.id, 1, last);
			await h.book.confirmStanding?.(input);
			await must(
				taskLedger().migrations?.find((m) => m.name === "standing-dispatch"),
			).up(h.sql);
			await tick([h], once.date, "15:00");
			expect(h.runtime.turns).toHaveLength(1);
			expect(await h.book.standingSchedules?.(task.id)).toEqual(
				last === "pause" ? [{ ...remaining, nextRun: null, paused: true }] : [],
			);
			const current = must(await h.book.get(task.id));
			expect(current).toMatchObject({
				nextRun: null,
				standing: true,
				status: "open",
			});
			const [listed] = (await h.book.listPage?.({ limit: 1 }))?.tasks ?? [];
			expect([listed?.nextRun, listed?.nextRunZone]).toEqual([null, undefined]);
			const manual = must(await h.book.startNextCampaign?.(current, submit()));
			expect(manual.status).toBe("answered");
			expect(
				(
					await h.book.listTodosPage?.({
						conversationId: manual.session.conversationId,
						limit: 5,
					})
				)?.todos,
			).toEqual([work]);
			await tick([h], "2099-05-02", "15:00");
			expect(h.runtime.turns).toHaveLength(2);
		});
	}

	test("a disabled host does not spend a timing; a disabled owner, stale assignment, archive or recreated agent cannot start one", async () => {
		const team = crypto.randomUUID();
		const initial = await boot(team);
		const { task } = await confirm(initial, await initial.book.create(), [
			once,
		]);
		await shutdown();
		const off = await boot(team, false);
		await tick([off]);
		expect(off.runtime.turns).toHaveLength(0);
		expect((await off.book.get(task.id))?.nextRun).toEqual(task.nextRun);
		await shutdown();
		const h = await boot(team);
		const another = async (time: string) =>
			(await confirm(h, await h.book.create(), [{ ...once, time }])).task;
		const changed = await another("11:00");
		const away = await h.book.change(changed, {
			kind: "assign",
			agent: "guide",
		});
		await h.book.change(away, { kind: "assign", agent: "scout" });
		await h.book.change(await another("11:00"), { kind: "archive" });
		await tick([h], once.date, "11:00");
		expect(h.runtime.turns).toHaveLength(0);
		const replacement = await another("13:00");
		await h.sql`UPDATE principals SET disabled_at=clock_timestamp() WHERE id=${team}`;
		try {
			await tick([h]);
		} finally {
			await h.sql`UPDATE principals SET disabled_at=NULL WHERE id=${team}`;
		}
		expect(h.runtime.turns).toHaveLength(0);
		await shutdown();
		const fresh = await boot(team);
		expect((await fresh.book.get(task.id))?.nextRun).toBeNull();
		await fresh.sql`UPDATE agents SET created_at=created_at+interval '1 second' WHERE guild_id=${team} AND name='scout'`;
		await tick([fresh], once.date, "13:00");
		expect(fresh.runtime.turns).toHaveLength(0);
		expect((await fresh.book.get(replacement.id))?.sessions).toHaveLength(0);
	}, 20_000);

	test("a failed submission consumes only its weekly occurrence; reboot cannot replay it", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const weekly: Recurrence = {
			kind: "weekly",
			weekdays: ["mon"],
			time: "10:00",
		};
		const { task } = await confirm(
			h,
			await h.book.create({ assignee: "scout" }),
			[weekly],
		);
		const due = must(task.nextRun ?? undefined);
		let attempts = 0;
		must(h.server.team.taskConversation).withSubmission = async () => {
			attempts++;
			throw new Error("lost after claim");
		};
		await tick([h], due);
		expect(attempts).toBe(1);
		expect((await h.book.get(task.id))?.sessions).toEqual([]);
		await shutdown();
		const fresh = await boot(team);
		await tick([fresh], due);
		expect(fresh.runtime.turns).toHaveLength(0);
		await tick([fresh], new Date(due.getTime() + 7 * 86_400_000));
		expect(fresh.runtime.turns).toHaveLength(1);
	}, 20_000);

	test("close and reopen while resolving a claimed occurrence revokes that pending start", async () => {
		const h = await boot();
		const { task } = await confirm(
			h,
			await h.book.create({ assignee: "scout" }),
			[once],
		);
		const open = must(h.server.team.taskConversation);
		const submit = must(open.withSubmission);
		let reopened = false;
		open.withSubmission = async (...args) => {
			const closed = await h.book.change(task, { kind: "complete" });
			await h.book.change(closed, { kind: "reopen" });
			reopened = true;
			return submit(...args);
		};
		await tick([h]);
		expect(reopened).toBe(true);
		expect(h.runtime.turns).toHaveLength(0);
		expect((await h.book.get(task.id))?.sessions).toEqual([]);
	});

	for (const action of [
		"stop",
		"pause",
		"remove",
		"reassign",
		"archive",
	] as const) {
		test(`${action} after publication wins before dispatch; neither a campaign nor a replay`, async () => {
			const h = await boot();
			const { task } = await confirm(
				h,
				await h.book.create({ assignee: "scout" }),
				[once],
			);
			const open = must(h.server.team.taskConversation);
			const submit = must(open.withSubmission);
			let interrupted = false;
			open.withSubmission = (speaker, manager, request, send) => {
				const start = must(manager.startRun);
				manager.startRun = async (id) => {
					const lease = await start(id);
					if (action === "stop") {
						const live = await h.open(id);
						if (await live.stopRequest?.(crypto.randomUUID()))
							throw new Error("wrong stop target");
						if (!(await live.stopRequest?.(request.requestId)))
							throw new Error("stop failed");
					} else if (action === "pause" || action === "remove") {
						await h.book.changeStandingSchedule?.(task.id, 0, action);
					} else {
						const current = must(await h.book.get(task.id));
						const prior = await h.book.change(
							current,
							action === "archive"
								? { kind: "archive" }
								: { kind: "assign", agent: "guide" },
						);
						await h.book.change(
							prior,
							action === "archive"
								? { kind: "reopen" }
								: { kind: "assign", agent: "scout" },
						);
					}
					interrupted = true;
					return lease;
				};
				return submit(speaker, manager, request, send);
			};
			await tick([h]);
			expect(interrupted).toBe(true);
			await tick([h]);
			expect(h.runtime.turns).toHaveLength(0);
			const after = must(await h.book.get(task.id));
			expect(after.sessions).toHaveLength(1);
			expect(after.nextRun).toBeNull();
			expect(
				await h.book.campaign?.(must(after.sessions[0]).conversationId),
			).toBeUndefined();
		});
	}

	test("only a linked confirmed decision upgrades, preserving its time zone and assignment revision", async () => {
		const h = await boot();
		const zone = timeZone();
		try {
			setTimeZone("Asia/Taipei");
			const { input, task } = await confirm(
				h,
				await h.book.create({ assignee: "guide" }),
				[daily],
			);
			await h.sql`DELETE FROM ledger_standing_schedules WHERE request_id=${input.id}`;
			setTimeZone("UTC");
			const migration = must(
				taskLedger().migrations?.find((m) => m.name === "standing-dispatch"),
			);
			await migration.up(h.sql);
			await tick([h], once.date, "04:00");
			expect(h.runtime.turns).toHaveLength(1);
			await migration.up(h.sql);
			await tick([h], once.date, "12:00");
			expect(h.runtime.turns).toHaveLength(1);
			const saved = must(await h.book.get(task.id));
			expect(saved.nextRun).toEqual(new Date("2099-05-02T04:00:00Z"));
			expect(
				(await h.book.campaign?.(must(saved.sessions[0]).conversationId))?.brief
					.version,
			).toBe(task.version);
		} finally {
			setTimeZone(zone);
		}
	});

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
