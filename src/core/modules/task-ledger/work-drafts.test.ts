import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import { FakeRuntime } from "../../agents/agent-team-fake-runtime.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { attachReplyFile } from "../../shared/reply-files.ts";
import { describeDb, requireDatabase } from "../../testing/database.ts";
import {
	callRegisteredTool,
	registeredTools,
	toolNamed,
} from "../../testing/run-tool.ts";
import { testHost } from "../../testing/test-host.ts";
import { workDraftsMigration } from "./schema.ts";
import { ledgerService } from "./service.ts";

class Runtime extends FakeRuntime {
	async steer() {
		return false;
	}
	pendingConfirmation() {
		return undefined;
	}
}

async function boot() {
	const runtime = new Runtime();
	const principal = crypto.randomUUID();
	const identity = { provider: "draft-test", subject: principal };
	const team = crypto.randomUUID();
	const host = await testHost({
		discord: false,
		runtime,
		config: {
			team: { id: team },
			access: {
				owners: [
					{ name: "Ada", principal, identities: [`draft-test:${principal}`] },
					{ name: "Bo", principal: "bo" },
				],
			},
			coordinator: "guide",
			agents: ["guide", "scout"].map((name) => ({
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
				}),
			},
		],
	});
	try {
		const { services } = host.context;
		const server = services.get(AGENTS);
		const deadline = Date.now() + 3000;
		while (!server.directory.agent("scout") && Date.now() < deadline)
			await Bun.sleep(10);
		const people = services.get(IDENTITY);
		const speaker = {
			...(await people.speakerFor(principal)),
			identity,
			id: `draft-test:${principal}`,
		};
		const ledger = services.get(TASK_LEDGER);
		const tab = () => ledger.forOwner(speaker);
		const other = ledger.forOwner(await people.speakerFor("bo"));
		const home = agentRoomKey("desk", "guide");
		const guide = ledger.forTurn({
			speaker,
			channel: home,
			agent: { name: "guide", session: home, home },
		});
		const open = server.team.taskConversation;
		if (!open) throw new Error("missing task conversation");
		return {
			host,
			team,
			runtime,
			speaker,
			server,
			ledger,
			tab,
			book: tab(),
			other,
			guide,
			people,
			open: (id: string) => open(speaker, tab(), id),
			sql: host.context.database(),
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

function submission(recheck = async () => {}, veto = () => false) {
	return { requestId: crypto.randomUUID(), recheck, veto };
}

const work = {
	assignee: "scout",
	description: "  First line\n'📜'\\\t%_\n",
	work: {},
};

describeDb("starting work from an owner's saved document", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		h = await boot();
	});
	afterAll(async () => {
		await h?.host.stop();
	});

	test("an unlinked login cannot fetch, search or replace a saved brief even while the principal remains an owner", async () => {
		const { sql, speaker, book } = h;
		const task = await book.create({ description: "private draft" });
		const { provider, subject } = speaker.identity;
		await sql`DELETE FROM principal_identities WHERE provider=${provider} AND subject=${subject}`;
		try {
			const reads = await Promise.allSettled([
				book.get(task.id),
				book.list({ query: task.description }),
				book.change(task, { kind: "assign", agent: "scout" }),
			]);
			expect(
				reads.map((r) => (r.status === "rejected" ? r.reason.code : "leaked")),
			).toEqual(["denied", "denied", "denied"]);
		} finally {
			await sql`INSERT INTO principal_identities (provider, subject, principal_id, source) VALUES (${provider}, ${subject}, ${speaker.principalId}, 'config')`;
		}
		expect(await book.get(task.id)).toEqual(task);
	});

	test("legacy preparation cannot deliver an unconfirmed saved document from either tab", async () => {
		const { book, tab, server, speaker, runtime } = h;
		const input = {
			title: "branch",
			description: "not confirmed",
			assignee: "scout",
			work: {},
		};
		const draft = await book.create(input);
		const before = runtime.turns.length;
		const prepared = await book
			.change(draft, { kind: "newSession" })
			.catch((error) => {
				expect(error.code).toBe("conflict");
				return undefined;
			});
		if (prepared) {
			const id = prepared.sessions[0]?.conversationId;
			const open = server.team.taskConversation;
			if (!id || !open) throw new Error("missing task conversation");
			await Promise.all(
				[book, tab()].map(async (manager) => {
					const conversation = await open(speaker, manager, id);
					await conversation.handoff(
						draft.description,
						undefined,
						undefined,
						crypto.randomUUID(),
					);
				}),
			);
		}
		expect(runtime.turns.length - before).toBe(0);
		expect((await book.get(draft.id))?.sessions).toEqual([]);
	});

	test("two independent pools confirm one revision with distinct request ids: one conversation, one admission and one actual turn", async () => {
		const { book, runtime, sql, speaker, server, people } = h;
		const draft = await book.create(work);
		const before = runtime.turns.length;
		const second = new SQL(requireDatabase());
		try {
			const peer = ledgerService(second, {
				identity: people,
				server,
			}).ledger.forOwner(speaker);
			const copy = await peer.get(draft.id);
			if (!copy) throw new Error("missing second view");
			const ready = Promise.withResolvers<void>();
			let waiting = 0;
			const rendezvous = async () => {
				if (++waiting === 2) ready.resolve();
				await ready.promise;
			};
			const results = await Promise.allSettled([
				book.startDraft(draft, submission(rendezvous)),
				peer.startDraft(copy, submission(rendezvous)),
			]);
			const winner = results.find((r) => r.status === "fulfilled");
			expect(
				results.find((r) => r.status === "rejected")?.reason,
			).toMatchObject({ code: "conflict" });
			if (!winner) throw new Error("neither client started");
			const { session, version, status } = winner.value;
			expect(status).toBe("answered");
			expect(version).toBe(draft.version + 1);
			const saved = await peer.get(draft.id);
			expect(saved?.sessions).toEqual([session]);
			expect(saved?.work?.initial).toEqual({
				document: work.description,
				version: draft.version,
				assignmentVersion: draft.assignmentVersion,
				agent: work.assignee,
				conversationId: session.conversationId,
			});
			if (!saved) throw new Error("missing started work");
			for (const stale of [draft, saved])
				await expect(
					peer.startDraft(stale, submission()),
				).rejects.toMatchObject({ code: "conflict" });
			expect(
				await sql`SELECT pending FROM ledger_turn_requests WHERE conversation_id = ${session.conversationId}`,
			).toEqual([{ pending: false }]);
			expect(
				runtime.turns.slice(before).map((t) => [t.provenance, t.text]),
			).toEqual([["handoff", taskHandoffText(work.description)]]);
			expect(
				(await book.history(session.conversationId))?.messages.map((m) => [
					m.role,
					m.text,
				]),
			).toEqual([
				["handoff", work.description],
				["assistant", "scout ok"],
			]);
		} finally {
			await second.close();
		}
	});

	test("save, edit, assign and browse are inert; a stale revision, assignment, login or foreign book never starts", async () => {
		const { book, tab, runtime, guide, other } = h;
		const before = runtime.turns.length;
		const draft = await book.create({ work: { source: "opaque/old:segment" } });
		const edited = await tab().change(draft, {
			kind: "edit",
			title: "owner note",
			description: "write a report",
		});
		const assigned = await book.change(edited, {
			kind: "assign",
			agent: "guide",
		});
		const changed = await tab().change(assigned, {
			kind: "assign",
			agent: "scout",
		});
		const latest = await book.change(changed, {
			kind: "edit",
			title: "new title",
			description: "only this",
		});
		for (const old of [
			draft,
			edited,
			assigned,
			changed,
			{ ...latest, assignmentVersion: assigned.assignmentVersion },
		])
			await expect(book.startDraft(old, submission())).rejects.toMatchObject({
				code: "conflict",
			});
		await expect(
			book.startDraft(
				latest,
				submission(undefined, () => true),
			),
		).rejects.toMatchObject({ code: "denied" });
		await expect(other.startDraft(latest, submission())).rejects.toMatchObject({
			code: "not-found",
		});
		await expect(guide.startDraft(latest, submission())).rejects.toMatchObject({
			code: "denied",
		});
		await expect(guide.create(work)).rejects.toMatchObject({ code: "denied" });
		expect(await other.get(latest.id)).toBeUndefined();
		expect(await other.list({ query: "only this" })).toEqual([]);
		expect(JSON.stringify(await guide.get(latest.id))).not.toContain(
			"opaque/old:segment",
		);
		expect((await book.list({ query: "only this" }))[0]?.work).toEqual(
			draft.work,
		);
		expect(await book.get(draft.id)).toEqual(latest);
		expect(latest.sessions).toEqual([]);
		expect(runtime.turns.length).toBe(before);
	});

	test("a read-only source stays unchanged; the receiving coordinator gets only the confirmed text and worker tools (seed 73)", async () => {
		const { book, host, ledger, open, runtime } = h;
		let seed = 73;
		const canaries = Array.from({ length: 8 }, (_, i) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return `secret-${seed}-${["\n", "'", "\t", "\\", "\u4e2d", "%_", "🍀", "\u0301"][i]}`;
		});
		const secret = (n: number) => canaries[n] ?? "unexpected";
		const source = await book.change(
			await book.create({
				title: secret(0),
				description: secret(1),
				assignee: "guide",
			}),
			{ kind: "newSession" },
		);
		const id = source.sessions[0]?.conversationId;
		if (!id) throw new Error("missing source");
		runtime.during = () =>
			attachReplyFile({ name: "private.pdf", data: new Uint8Array([42]) });
		try {
			await (await open(id)).run(secret(2));
		} finally {
			runtime.during = undefined;
		}
		const archived = await book.change(source, { kind: "archive" });
		const history = await book.history(id);
		const file = history?.messages[1]?.files[0];
		if (!file) throw new Error("expected source attachment");
		const before = runtime.turns.length;
		const pointer = `${id}:${secret(3)}`;
		const options = {
			source: pointer,
			initial: { document: "forged" },
			grant: file.id,
		};
		const saving = book.create({
			title: secret(4),
			description: secret(5),
			work: options,
		});
		options.source = "replaced";
		const draft = await saving;
		expect(draft.work).toEqual({ source: pointer });
		expect(draft.id).not.toBe(source.id);
		const assigned = await book.change(draft, {
			kind: "assign",
			agent: "guide",
			handoff: secret(6),
		});
		const noted = await book.change(assigned, {
			kind: "progress",
			text: secret(7),
		});
		const confirmed = await book.change(noted, {
			kind: "edit",
			title: secret(4),
			description: "yes",
		});
		expect(runtime.turns.length).toBe(before);
		const { session } = await book.startDraft(confirmed, submission());
		const turn = runtime.turns[before];
		if (!turn?.agent) throw new Error("missing turn");
		expect(runtime.turns.length).toBe(before + 1);
		expect(turn.text).toBe(taskHandoffText("yes"));
		expect(turn.provenance).toBe("handoff");
		expect(turn.byMessage).not.toBe(true);
		expect(turn.confirmed).not.toBe(true);
		expect(turn.attachments).toBeUndefined();
		expect(turn.channel).toBe(`agenttask:${session.conversationId}`);
		const context = host.sessionContext(turn.agent);
		context.speaker = () => turn.speaker;
		context.byMessage = () => turn.byMessage === true;
		context.provenance = () => turn.provenance;
		const tools = (
			await Promise.all(
				host.context
					.sessions()
					.plan.tools.filter((t) => t.name.startsWith("tool:task_"))
					.map((tool) => registeredTools(tool.snapshot().factory(context))),
			)
		).flat();
		expect(tools.map((t) => t.name).sort()).toEqual([
			"task_current",
			"task_defer",
			"task_report",
		]);
		const current = await callRegisteredTool(
			toolNamed(tools, "task_current"),
			{ id: source.id },
			false,
		);
		const worker = ledger.forTurn({
			channel: turn.channel,
			speaker: turn.speaker,
			agent: turn.agent,
		});
		expect(JSON.parse(current.text)).toMatchObject({
			id: draft.id,
			title: "",
			handoff: "",
			description: "yes",
			progress: "",
		});
		expect(await worker.get(source.id)).toBeUndefined();
		await expect(worker.historyFile(id, file.id)).rejects.toMatchObject({
			code: "denied",
		});
		expect(
			await book.historyFile(session.conversationId, file.id),
		).toBeUndefined();
		const shown = JSON.stringify([
			turn,
			current,
			await worker.get(draft.id),
			await worker.list({ previews: true }),
		]);
		for (const value of [
			...canaries,
			source.id,
			id,
			file.id,
			file.name,
			"forged",
		]) {
			expect(shown).not.toContain(JSON.stringify(value).slice(1, -1));
			expect(await worker.list({ query: value })).toEqual([]);
		}
		const started = await book.get(draft.id);
		if (!started?.work?.initial) throw new Error("missing confirmation");
		const original = structuredClone(started.work);
		started.work.initial.document = "local edit";
		const newer = await book.change(started, {
			kind: "edit",
			title: "later",
			description: "not the original",
		});
		expect(newer.work).toEqual(original);
		expect((await worker.get(draft.id))?.description).toBe("yes");
		expect(await worker.list({ query: "not the original" })).toEqual([]);
		const progressed = await worker.change(newer, {
			kind: "progress",
			text: "done",
		});
		expect(progressed.history).toHaveLength(1);
		expect(progressed.work).toBeUndefined();
		const done = await book.change(progressed, { kind: "complete" });
		await book.change(done, { kind: "archive" });
		expect((await book.get(draft.id))?.work).toEqual(original);
		expect(await book.get(source.id)).toEqual(archived);
		expect(await book.history(id)).toEqual(history);
	});

	test("a replacement definition with the same name cannot receive a previous assignment", async () => {
		const {
			server: { team },
			book,
			speaker,
			runtime,
		} = h;
		const input = { name: "clerk", displayName: "Clerk", prompt: "Help." };
		await team.createAgent(speaker, input);
		const draft = await book.create({ ...work, assignee: input.name });
		await team.archive(undefined, input.name);
		await team.remove(input.name);
		await team.createAgent(speaker, input);
		const before = runtime.turns.length;
		await expect(book.startDraft(draft, submission())).rejects.toMatchObject({
			code: "invalid",
		});
		expect(await book.get(draft.id)).toEqual(draft);
		expect(runtime.turns.length).toBe(before);
	});

	for (const action of [
		"edit",
		"assign",
		"archive",
		"unlink",
		"veto",
	] as const) {
		test(`after publication, ${action} before dispatch prevents any runtime call`, async () => {
			const { book, tab, runtime, sql, speaker } = h;
			const draft = await book.create(work);
			const before = runtime.turns.length;
			let changed = false;
			const { provider, subject } = speaker.identity;
			const request = submission(
				async () => {
					if (
						changed ||
						!(await book.statusCards()).some(
							(card) => card.taskId === draft.id && card.status === "running",
						)
					)
						return;
					const current = await tab().get(draft.id);
					if (!current) throw new Error("missing task");
					if (action === "unlink")
						await sql`DELETE FROM principal_identities WHERE provider=${provider} AND subject=${subject}`;
					else if (action === "edit")
						await tab().change(current, {
							kind: action,
							title: "new",
							description: "not approved",
						});
					else if (action === "assign")
						await tab().change(current, { kind: action, agent: "guide" });
					else if (action === "archive")
						await tab().change(current, { kind: action });
					changed = true;
				},
				() => action === "veto" && changed,
			);
			try {
				await expect(book.startDraft(draft, request)).rejects.toThrow();
				expect(changed).toBe(true);
				expect(runtime.turns.length).toBe(before);
				if (action === "unlink")
					await expect(book.get(draft.id)).rejects.toMatchObject({
						code: "denied",
					});
			} finally {
				if (action === "unlink" && changed)
					await sql`INSERT INTO principal_identities (provider, subject, principal_id, source) VALUES (${provider}, ${subject}, ${speaker.principalId}, 'config')`;
			}
		});
	}

	test("exact Stop in another tab during preparation cancels only that opening; manual speech can continue", async () => {
		const { book, tab, open, runtime } = h;
		const draft = await book.create(work);
		const before = runtime.turns.length;
		let stopped = false;
		const request = submission(async () => {
			const target = (await tab().get(draft.id))?.work?.initial;
			if (stopped || !target) return;
			const handle = await open(target.conversationId);
			expect(await handle.stopRequest?.(crypto.randomUUID())).toBe(false);
			expect(await handle.stopRequest?.(request.requestId)).toBe(true);
			stopped = true;
		});
		const { session, status } = await book.startDraft(draft, request);
		expect(stopped).toBe(true);
		expect(status).toBe("stopped");
		expect((await book.history(session.conversationId))?.messages).toEqual([]);
		expect(runtime.turns.length).toBe(before);
		const handle = await open(session.conversationId);
		expect(await handle.stopRequest?.(request.requestId)).toBe(false);
		await expect(
			handle.run("reuse", undefined, undefined, request.requestId),
		).rejects.toThrow();
		await expect(handle.handoff(work.description)).rejects.toThrow();
		expect(runtime.turns.length).toBe(before);
		expect((await handle.run("continue")).ok).toBe(true);
		expect(runtime.turns.slice(before).map((t) => t.text)).toEqual([
			"continue",
		]);
	});

	test("loss after commit leaves one reusable link, never an automatic retry or a second confirmation", async () => {
		const { book, host, server, people, runtime, speaker } = h;
		const draft = await book.create(work);
		const before = runtime.turns.length;
		await expect(
			book.startDraft(
				draft,
				submission(async () => {
					if ((await book.get(draft.id))?.work?.initial)
						throw new Error("lost response");
				}),
			),
		).rejects.toThrow("lost response");
		const restarted = ledgerService(host.context.database(), {
			server,
			identity: people,
		});
		await restarted.recover();
		const next = restarted.ledger.forOwner(speaker);
		const current = await next.get(draft.id);
		const first = current?.work?.initial;
		if (!first || !current) throw new Error("lost confirmed revision");
		expect(first.document).toBe(work.description);
		expect(current.sessions).toHaveLength(1);
		await expect(next.startDraft(current, submission())).rejects.toMatchObject({
			code: "conflict",
		});
		expect(runtime.turns.length).toBe(before);
		const handle = await server.team.taskConversation?.(
			speaker,
			next,
			first.conversationId,
		);
		expect((await handle?.run("new instruction"))?.ok).toBe(true);
		expect(runtime.turns.slice(before).map((turn) => turn.text)).toEqual([
			"new instruction",
		]);
	});

	test("migration replay keeps legacy links, drafts and the original confirmation", async () => {
		const { book, sql, open } = h;
		const one = await book.change(await book.create({ assignee: "scout" }), {
			kind: "newSession",
		});
		const two = await book.change(one, { kind: "newSession" });
		const draft = await book.create(work);
		const started = await book.create(work);
		await book.startDraft(started, submission());
		const confirmed = await book.get(started.id);
		await workDraftsMigration.up(sql);
		await workDraftsMigration.up(sql);
		expect(await book.get(draft.id)).toEqual(draft);
		expect(await book.get(started.id)).toEqual(confirmed);
		expect(await book.get(two.id)).toEqual(two);
		expect(two.sessions).toHaveLength(2);
		for (const { conversationId } of two.sessions) {
			const handle = await open(conversationId);
			await handle.run(conversationId);
			expect((await book.history(conversationId))?.messages[0]?.text).toBe(
				conversationId,
			);
		}
	});

	test("a saved draft may be empty or unassigned, but only a nonempty, deliverable version can open", async () => {
		for (const input of [
			{ ...work, description: " \n" },
			{ ...work, assignee: null },
			{ ...work, description: "📜".repeat(262145) },
		]) {
			const draft = await h.book.create(input);
			await expect(
				h.book.startDraft(draft, submission()),
			).rejects.toMatchObject({ code: "invalid" });
			expect((await h.book.get(draft.id))?.sessions).toEqual([]);
		}
		const old = await h.book.create({
			assignee: "scout",
			description: "legacy",
		});
		await expect(h.book.startDraft(old, submission())).rejects.toMatchObject({
			code: "conflict",
		});
	});
});
