import { afterAll, beforeAll, expect, test } from "bun:test";
import { AgentServerTeam } from "../../agents/agent-team.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import type { ChannelKey } from "../../domain/sessions.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { describeDb } from "../../testing/database.ts";
import {
	callRegisteredTool,
	registeredTools,
	toolNamed,
} from "../../testing/run-tool.ts";
import { testHost } from "../../testing/test-host.ts";
import type * as tasks from "./ledger.ts";
import type { TaskChange } from "./ledger-port.ts";
import { transitions } from "./transitions.ts";

const names = ["guide", "scout", "scribe"];
const room = (name: string) => agentRoomKey("desk", name);
function turn(speaker: Speaker, name: string) {
	const home = room(name);
	return { speaker, channel: home, agent: { name, home, session: home } };
}

function delegated(
	speaker: Speaker,
	{ agent: name, conversationId, taskId }: tasks.TaskSession,
) {
	const home: ChannelKey = `agenttask:${conversationId}`;
	return {
		speaker,
		channel: home,
		agent: { name, home, session: home, task: { taskId, conversationId } },
	};
}

function latest(task: tasks.TaskSummary) {
	const session = task.sessions.at(-1);
	if (!session) throw new Error("expected a new session");
	return session;
}

async function boot(
	teamId: string,
	primary = "guide",
	formerIds: string[] = [],
) {
	let turns = 0;
	const host = await testHost({
		discord: false,
		config: {
			access: {
				owners: [
					{ name: "Ada", principal: "ada" },
					{ name: "Bo", principal: "bo" },
				],
			},
			team: { id: teamId, formerIds },
			coordinator: primary,
			agents: names.map((name) => ({
				name,
				displayName: name,
				prompt: "Answer questions.",
			})),
		},
		plugins: [
			taskLedger(),
			{
				name: "desk",
				setup: () => ({
					surfaces: [
						{
							surface: "desk",
							agentRooms: true,
							agentRoomsOwnersOnly: true,
							start: async () => undefined,
							sendReply: async () => undefined,
						},
					],
					events: {
						turnStarted: () => {
							turns++;
						},
					},
				}),
			},
		],
	});
	try {
		const { services } = host.context;
		const server = services.get(AGENTS);
		const deadline = Date.now() + 3000;
		while (
			names.some((name) => !server.directory.agent(name)) &&
			Date.now() < deadline
		)
			await Bun.sleep(10);
		expect(server.team.coordinator()).toBe(primary);
		const identity = services.get(IDENTITY);
		const ada = await identity.speakerFor("ada");
		const bo = await identity.speakerFor("bo");
		expect(TASK_LEDGER.id).toBe("roundtable.task-ledger");
		const ledger = services.get(TASK_LEDGER);
		return {
			ledger,
			server,
			ada,
			bo,
			owner: ledger.forOwner(ada),
			other: ledger.forOwner(bo),
			guide: ledger.forTurn(turn(ada, "guide")),
			scout: ledger.forTurn(turn(ada, "scout")),
			worker: (session: tasks.TaskSession) =>
				ledger.forTurn(delegated(ada, session)),
			turns: () => turns,
			host,
			stop: host.stop,
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

describeDb("the task ledger on a host", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		h = await boot(crypto.randomUUID());
	});
	afterAll(async () => {
		await h?.stop();
	});

	test("a blank task can wait; neither assigning nor reading creates a session or a turn", async () => {
		const empty = await h.owner.create();
		expect(empty).toMatchObject({
			title: "",
			description: "",
			assignee: null,
			status: "open",
			version: 1,
			sessions: [],
		});
		expect(await h.guide.get(empty.id)).toEqual(empty);
		await expect(
			h.owner.change(empty, { kind: "newSession" }),
		).rejects.toMatchObject({ code: "invalid" });
		const task = await h.guide.change(empty, {
			kind: "assign",
			agent: "scout",
		});
		expect(task.sessions).toEqual([]);
		await expect(h.scout.get(task.id)).rejects.toMatchObject({
			code: "denied",
		});
		expect(await h.other.get(task.id)).toBeUndefined();
		expect(h.turns()).toBe(0);
	});

	test("an agent on an owner's turn is never the owner, even with manager fields in the input", async () => {
		const initial = await h.guide.create({
			title: "Safety",
			assignee: "scout",
		});
		const task = await h.owner.change(initial, { kind: "newSession" });
		const scout = h.worker(latest(task));
		await expect(scout.create()).rejects.toMatchObject({ code: "denied" });
		for (const change of [
			{ kind: "assign", agent: "scribe" },
			{ kind: "edit", title: "taken", description: "" },
			{ kind: "complete" },
			{ kind: "archive" },
			{ kind: "reopen" },
			{ kind: "newSession" },
		] as const)
			await expect(scout.change(task, change)).rejects.toMatchObject({
				code: "denied",
			});
		const input = {
			kind: "progress" as const,
			text: "first",
			role: "owner",
			assignee: "scribe",
			status: "archived",
			agent: "guide",
			ownerId: "bo",
			conversationId: "forged",
		};
		const pending = scout.change(task, input);
		Object.assign(input, { kind: "archive", text: "changed" });
		const updated = await pending;
		expect(updated).toMatchObject({
			status: "open",
			assignee: "scout",
			progress: "first",
			sessions: task.sessions,
			version: 3,
		});
		expect(updated.history[0]).toMatchObject({
			agent: "scout",
			change: { kind: "progress", text: "first" },
		});
		expect(JSON.stringify(updated)).not.toContain("forged");
		expect((await h.owner.get(task.id))?.history.slice(2)).toEqual([
			...updated.history,
		]);
	});

	test("only the current task session can file a follow-up, without a grant or a turn", async () => {
		const source = await h.owner.create({ assignee: "scout" });
		const active = await h.owner.change(source, { kind: "newSession" });
		const session = latest(active);
		const { agent } = delegated(h.ada, session);
		const offered = await h.host.sessionTools(agent);
		expect(offered.flatMap((entry) => entry.tools)).toContain("task_defer");
		for (const scope of [
			undefined,
			turn(h.ada, "guide").agent,
			{ ...agent, group: "shared" },
		]) {
			const names = (await h.host.sessionTools(scope)).flatMap(
				(entry) => entry.tools,
			);
			expect(names).not.toContain("task_defer");
		}
		const context = h.host.sessionContext(agent);
		context.speaker = () => h.ada;
		context.byMessage = () => true;
		const extension = h.host.context
			.sessions()
			.plan.tools.find((tool) => tool.name === "tool:task_defer");
		const team = h.server.team;
		if (!(team instanceof AgentServerTeam))
			throw new Error("expected agent team");
		const snapshot = extension?.snapshot();
		const selected = team.selection(agent).groups;
		expect(
			snapshot?.groups
				?.filter((g) => selected.includes(g.name))
				.flatMap((g) => g.tools),
		).toContain("task_defer");
		const tools = await registeredTools(snapshot?.factory(context));
		const file = (title: string) =>
			callRegisteredTool(
				toolNamed(tools, "task_defer"),
				{
					title,
					description: "Later",
					assignee: "scout",
					owner: "bo",
					kind: "newSession",
				},
				false,
			);
		const before = h.turns();
		for (const denied of [
			h.owner,
			h.guide,
			h.worker({ ...session, agent: "guide" }),
			h.ledger.forTurn(delegated(h.bo, session)),
		]) {
			await expect(
				denied.defer({ title: "Reject stale follow-up" }),
			).rejects.toMatchObject({ code: "denied" });
		}
		await expect(h.worker(session).defer({ title: " " })).rejects.toMatchObject(
			{ code: "invalid" },
		);
		const { text: id } = await file("Review next week");
		const draft = await h.guide.get(id);
		expect(draft).toMatchObject({
			title: "Review next week",
			description: "Later",
			version: 1,
			status: "open",
			assignee: null,
			sessions: [],
			history: [{ agent: "scout", change: { kind: "create", assignee: null } }],
		});
		expect(JSON.stringify(draft)).not.toContain('"bo"');
		const worker = h.worker(session);
		expect(await worker.get(id)).toBeUndefined();
		expect(await worker.list({ query: "Review next week" })).toEqual([]);
		expect(await h.other.get(id)).toBeUndefined();
		await expect(
			worker.change({ id, version: 1 }, { kind: "progress", text: "no" }),
		).rejects.toMatchObject({ code: "not-found" });
		expect(await h.owner.get(active.id)).toEqual(active);
		expect(h.turns()).toBe(before);
		const archived = await h.owner.change(active, { kind: "archive" });
		await file("Reject stale follow-up");
		const reopened = await h.owner.change(archived, { kind: "reopen" });
		const next = await h.owner.change(reopened, {
			kind: "assign",
			agent: "scribe",
		});
		await h.owner.change(next, { kind: "assign", agent: "scout" });
		await file("Reject stale follow-up");
		expect(await h.owner.list({ query: "Reject stale follow-up" })).toEqual([]);
	});

	test("a role, name, mismatched place or missing agent does not establish a manager", async () => {
		const worker = turn(h.ada, "scout");
		const forged = { ...worker, agent: { ...worker.agent, name: "guide" } };
		for (const view of [
			h.ledger.forTurn(forged),
			h.ledger.forTurn({ ...worker, agent: undefined }),
			h.ledger.forTurn({ ...worker, speaker: undefined }),
			h.ledger.forTurn({ ...worker, channel: room("guide") }),
			h.ledger.forTurn(turn(h.ada, "absent")),
			h.ledger.forTurn(turn({ ...h.ada, principalId: "nobody" }, "guide")),
			h.ledger.forOwner({ ...h.ada, principalId: SYSTEM_PRINCIPAL }),
			h.ledger.forOwner({ ...h.ada, tier: "member" }),
		])
			await expect(view.list()).rejects.toMatchObject({ code: "denied" });
		const bound = h.ledger.forTurn(worker);
		Object.assign(worker.agent, turn(h.ada, "guide").agent);
		await expect(bound.create()).rejects.toMatchObject({ code: "denied" });
		await expect(h.owner.create({ assignee: "absent" })).rejects.toMatchObject({
			code: "invalid",
		});
	});

	test("old grants, even after an assignment round trip, cannot overwrite a newer revision", async () => {
		const first = await h.owner.create({ assignee: "scout" });
		const initial = await h.owner.change(first, { kind: "newSession" });
		const scout = h.worker(latest(initial));
		const next = await h.owner.change(initial, {
			kind: "assign",
			agent: "scribe",
		});
		expect(await scout.get(initial.id)).toBeUndefined();
		expect(await scout.list()).toEqual([]);
		for (const version of [initial, next]) {
			await expect(
				scout.change(version, { kind: "progress", text: "stale" }),
			).rejects.toMatchObject({ code: "not-found" });
		}
		const back = await h.guide.change(next, { kind: "assign", agent: "scout" });
		expect(await scout.get(initial.id)).toBeUndefined();
		await expect(
			scout.change(back, { kind: "progress", text: "late" }),
		).rejects.toMatchObject({ code: "not-found" });
		const again = await h.guide.change(back, { kind: "newSession" });
		const fresh = h.worker(latest(again));
		await expect(
			fresh.change(initial, { kind: "progress", text: "late" }),
		).rejects.toMatchObject({ code: "conflict" });
		expect(await fresh.get(initial.id)).toEqual({
			...again,
			sessions: [latest(again)],
			history: [],
		});
		const unassigned = await h.guide.change(again, {
			kind: "assign",
			agent: null,
		});
		expect(unassigned.assignee).toBeNull();
		expect(await fresh.get(initial.id)).toBeUndefined();
	});

	test("recreating a definition under the same name never revives its grants", async () => {
		const { team } = h.server;
		const input = {
			name: "clerk",
			displayName: "Clerk",
			prompt: "Check totals.",
		};
		await team.createAgent(h.ada, input);
		const initial = await h.guide.create({ assignee: input.name });
		const task = await h.owner.change(initial, { kind: "newSession" });
		const old = latest(task);
		const worker = h.worker(old);
		expect((await worker.get(task.id))?.id).toBe(task.id);
		await team.archive(undefined, input.name);
		await expect(worker.list()).rejects.toMatchObject({ code: "denied" });
		await expect(
			h.owner.create({ assignee: input.name }),
		).rejects.toMatchObject({ code: "invalid" });
		await team.remove(input.name);
		await team.createAgent(h.ada, input);
		expect(await worker.list()).toEqual([]);
		expect(await h.owner.resolveSession(old.conversationId)).toBeUndefined();
		await expect(
			h.owner.change(task, { kind: "newSession" }),
		).rejects.toMatchObject({ code: "invalid" });
		expect(await h.guide.get(task.id)).toEqual(task);
		const assigned = await h.owner.change(task, {
			kind: "assign",
			agent: input.name,
		});
		const fresh = await h.owner.change(assigned, { kind: "newSession" });
		expect(await worker.get(task.id)).toBeUndefined();
		expect((await h.worker(latest(fresh)).get(task.id))?.id).toBe(task.id);
	});

	test("a task session cannot assume its definition's other roles or conversations", async () => {
		const first = await h.owner.create({ title: "First", assignee: "guide" });
		const other = await h.owner.create({
			title: "Elsewhere",
			assignee: "guide",
		});
		const a = await h.guide.change(first, { kind: "newSession" });
		const b = await h.guide.change(a, { kind: "newSession" });
		const c = await h.guide.change(other, { kind: "newSession" });
		const pending = delegated(h.ada, latest(a));
		const worker = h.ledger.forTurn(pending);
		Object.assign(pending.agent.task, {
			taskId: c.id,
			conversationId: latest(c).conversationId,
		});
		expect((await worker.get(a.id))?.sessions).toEqual([latest(a)]);
		expect((await worker.list()).map((t) => t.sessions)).toEqual([[latest(a)]]);
		expect(await worker.get(c.id)).toBeUndefined();
		expect(await worker.list({ query: "Elsewhere" })).toEqual([]);
		await expect(
			worker.change(c, { kind: "progress", text: "mine" }),
		).rejects.toMatchObject({ code: "not-found" });
		await expect(worker.change(b, { kind: "archive" })).rejects.toMatchObject({
			code: "denied",
		});
		await expect(
			worker.resolveSession(latest(b).conversationId),
		).rejects.toMatchObject({ code: "denied" });
		await expect(worker.create()).rejects.toMatchObject({ code: "denied" });
		for (const view of [
			h.worker({ ...latest(a), agent: "scout" }),
			h.worker({ ...latest(a), taskId: c.id }),
			h.worker({ ...latest(a), conversationId: crypto.randomUUID() }),
			h.ledger.forTurn(delegated(h.bo, latest(a))),
		])
			expect(await view.list()).toEqual([]);
		await expect(h.ledger.forTurn(pending).list()).rejects.toMatchObject({
			code: "denied",
		});
	});

	test("handoffs disclose only task data, the new summary and this assignment's progress (seed 71)", async () => {
		let seed = 71;
		const samples = [
			"%_",
			"'",
			"\n",
			"\u{1f340}",
			"\\",
			"\t",
			"\u0301",
			"\u4e2d",
		];
		const marker = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return `old-${seed}-${samples[seed % samples.length]}`;
		};
		let task = await h.owner.create({ title: "Public", description: "Body" });
		const privateValues: string[] = [];
		for (let n = 0; n < 8; n++) {
			const agent = n % 2 ? "scribe" : "scout";
			const handoff = marker();
			const assigned = await h.guide.change(task, {
				kind: "assign",
				agent,
				handoff,
			});
			expect(assigned.sessions).toEqual(task.sessions);
			task = await h.owner.change(assigned, { kind: "newSession" });
			const session = latest(task);
			const worker = h.worker(session);
			const seen = await worker.get(task.id);
			expect(seen).toMatchObject({
				title: "Public",
				description: "Body",
				handoff,
				progress: "",
				history: [],
				sessions: [session],
			});
			const rows = await worker.list({ query: handoff });
			expect(rows).toHaveLength(1);
			for (const secret of privateValues) {
				expect(JSON.stringify([seen, rows])).not.toContain(
					JSON.stringify(secret),
				);
				expect(await worker.list({ query: secret })).toEqual([]);
			}
			const text = marker();
			const updated = await worker.change(task, { kind: "progress", text });
			expect(updated.history).toHaveLength(1);
			expect(updated.sessions).toEqual([session]);
			for (const old of task.sessions.slice(0, -1)) {
				expect(
					await h.owner.resolveSession(old.conversationId),
				).toBeUndefined();
				expect(await h.worker(old).get(task.id)).toBeUndefined();
			}
			privateValues.push(text, handoff, session.conversationId);
			const [found] = await h.owner.list({ query: text });
			expect(found?.sessions).toEqual(task.sessions);
			const full = await h.owner.get(task.id);
			if (!full) throw new Error("missing task");
			task = full;
		}
		expect(task.sessions).toHaveLength(8);
		expect(task.history).toHaveLength(25);
	});

	const changes: Record<TaskChange["kind"], TaskChange> = {
		assign: { kind: "assign", agent: "scribe" },
		edit: { kind: "edit", title: "Changed", description: "New" },
		progress: { kind: "progress", text: "More" },
		newSession: { kind: "newSession" },
		complete: { kind: "complete" },
		archive: { kind: "archive" },
		reopen: { kind: "reopen" },
	};
	async function at(status: tasks.TaskSummary["status"]) {
		const initial = await h.owner.create({ assignee: "scout" });
		if (status === "open") return initial;
		return h.owner.change(initial, {
			kind: status === "completed" ? "complete" : "archive",
		});
	}
	for (const { from, event, to } of transitions) {
		test(`${from}: ${event} gives ${to} in one revision`, async () => {
			const task = await at(from);
			const result = await h.guide.change(task, changes[event]);
			expect(result).toMatchObject({
				id: task.id,
				status: to,
				version: task.version + 1,
			});
			expect(result.history.at(-1)?.change.kind).toBe(event);
			expect(await h.owner.get(task.id)).toEqual(result);
		});
	}
	test("unregistered changes leave every field and event untouched", async () => {
		for (const from of ["open", "completed", "archived"] as const) {
			const task = await at(from);
			for (const change of Object.values(changes)) {
				if (transitions.some((r) => r.from === from && r.event === change.kind))
					continue;
				await expect(h.owner.change(task, change)).rejects.toMatchObject({
					code: "transition",
				});
			}
			expect(await h.owner.get(task.id)).toEqual(task);
		}
	});

	test("concurrent progress and reassignment using the same version have exactly one winner", async () => {
		const initial = await h.guide.create({ assignee: "scout" });
		const task = await h.guide.change(initial, { kind: "newSession" });
		const scout = h.worker(latest(task));
		const results = await Promise.allSettled([
			h.owner.change(task, { kind: "assign", agent: "scribe" }),
			scout.change(task, { kind: "progress", text: "ready" }),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const now = await h.owner.get(task.id);
		expect(now?.version).toBe(3);
		expect(now?.history).toHaveLength(3);
		if (!now) throw new Error("lost task");
		if (now.assignee === "scribe") {
			expect(now.progress).toBe("");
			expect(results[1]).toMatchObject({
				status: "rejected",
				reason: { code: "not-found" },
			});
		} else {
			expect(now.progress).toBe("ready");
			expect(results[0]).toMatchObject({
				status: "rejected",
				reason: { code: "conflict" },
			});
		}
	});
});

describeDb("historical task sessions", () => {
	test("a team move keeps tasks, history and grants together at boot", async () => {
		const from = crypto.randomUUID();
		const to = crypto.randomUUID();
		const first = await boot(from);
		let task: tasks.LedgerTask;
		try {
			const assigned = await first.owner.create({
				title: "Move with team",
				assignee: "scout",
			});
			const session = await first.owner.change(assigned, {
				kind: "newSession",
			});
			task = await first.guide.change(session, {
				kind: "progress",
				text: "Saved",
			});
		} finally {
			await first.stop();
		}
		for (let run = 0; run < 2; run++) {
			const moved = await boot(to, "guide", [from]);
			try {
				expect(await moved.owner.get(task.id)).toEqual(task);
				expect(await moved.other.get(task.id)).toBeUndefined();
				expect((await moved.worker(latest(task)).get(task.id))?.progress).toBe(
					"Saved",
				);
				expect(
					await moved.owner.resolveSession(latest(task).conversationId),
				).toEqual(latest(task));
			} finally {
				await moved.stop();
			}
		}
	}, 20000);

	test("two links on one definition survive completion, archive and a host restart, isolated by owner and team", async () => {
		const team = crypto.randomUUID();
		const first = await boot(team);
		let archived: tasks.LedgerTask;
		try {
			const task = await first.owner.create({
				title: "Original",
				assignee: "scout",
			});
			const one = await first.guide.change(task, { kind: "newSession" });
			const two = await first.guide.change(one, { kind: "newSession" });
			expect(two.sessions).toHaveLength(2);
			expect(latest(one).conversationId).not.toBe(latest(two).conversationId);
			const note = await first
				.worker(latest(one))
				.change(two, { kind: "progress", text: "Needle_%" });
			const next = await first.owner.change(note, {
				kind: "progress",
				text: "Revised",
			});
			const completed = await first.owner.change(next, { kind: "complete" });
			expect(
				(await first.guide.list({ query: "needLE_%", status: "completed" }))[0]
					?.id,
			).toBe(task.id);
			archived = await first.guide.change(completed, { kind: "archive" });
			expect(first.turns()).toBe(0);
		} finally {
			await first.stop();
		}
		const foreign = await boot(crypto.randomUUID());
		try {
			expect(await foreign.owner.get(archived.id)).toBeUndefined();
			expect(await foreign.guide.list()).toEqual([]);
			await expect(
				foreign.owner.change(archived, { kind: "reopen" }),
			).rejects.toMatchObject({ code: "not-found" });
		} finally {
			await foreign.stop();
		}
		const after = await boot(team, "scribe");
		try {
			const main = after.ledger.forTurn(turn(after.ada, "scribe"));
			await expect(after.guide.list()).rejects.toMatchObject({
				code: "denied",
			});
			expect(await main.get(archived.id)).toEqual(archived);
			expect((await main.list({ query: "needle_%" }))[0]?.sessions).toEqual(
				archived.sessions,
			);
			expect(await after.other.list({ query: "Original" })).toEqual([]);
			await expect(
				after.other.change(archived, { kind: "reopen" }),
			).rejects.toMatchObject({ code: "not-found" });
			expect(
				await main.resolveSession(latest(archived).conversationId),
			).toBeUndefined();
			const restored = await main.change(archived, { kind: "reopen" });
			expect(restored.id).toBe(archived.id);
			expect(restored.sessions).toEqual(archived.sessions);
			for (const session of restored.sessions) {
				expect(session.conversationId).toMatch(
					/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
				);
				expect(
					await after.owner.resolveSession(session.conversationId),
				).toEqual(session);
				expect(await main.resolveSession(session.conversationId)).toEqual(
					session,
				);
				expect(
					await after.other.resolveSession(session.conversationId),
				).toBeUndefined();
			}
			expect(await after.owner.get(archived.id)).toEqual(restored);
			expect(after.turns()).toBe(0);
		} finally {
			await after.stop();
		}
	}, 20000);
});
