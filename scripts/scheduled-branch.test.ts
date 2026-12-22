import {
	afterAll,
	beforeAll,
	expect,
	setSystemTime,
	spyOn,
	test,
} from "bun:test";
import type {
	ArchivedHistoryView,
	TaskDetailView,
	TaskStatusView,
	TasksView,
	TaskWorkSource,
} from "../packages/web/src/api-types.ts";
import { until } from "../packages/web/src/testing/app-fixture.ts";
import { rest } from "../packages/web/src/testing/e-host.ts";
import { bootHandoff } from "../packages/web/src/testing/work-handoff-host.ts";
import { agentRoomKey } from "../src/core/agents/team-keys.ts";
import { channelKey } from "../src/core/contract/surface.ts";
import {
	bindTaskHistory,
	taskHistoryWriter,
} from "../src/core/domain/task-history.ts";
import { Scheduler } from "../src/core/modules/schedules/scheduler.ts";
import { describeDb } from "../src/core/testing/database.ts";
import { draftReadRaces } from "./draft-read-witness.ts";
import { finalSourceRaces } from "./scheduled-branch-races.ts";

function must<T>(value: T | undefined) {
	if (!value) throw Error("missing fixture");
	return value;
}
const document = "Only the confirmed branch brief";
const due = {
	kind: "every",
	startDate: "2099-01-02",
	time: "12:00",
	everyDays: 1,
} as const;

describeDb("scheduled branch after archived helper removal", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let clock: Scheduler;
	let root: string,
		taskId: string,
		id: string,
		conversation: string,
		generation: string,
		room: string,
		sourceURL: string;
	let prepared: string, draft: string, pausedId: string;
	const hiddenTitle = "linked branch “paused” 🪶";
	const http = (path: string, body?: unknown, who = "owner") =>
		rest(app, path, {
			who,
			headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	async function ok<T>(res: Response): Promise<T> {
		expect(res.status).toBe(200);
		const text = await res.text();
		for (const token of [room, generation, "private parent"])
			expect(text).not.toContain(token);
		return JSON.parse(text);
	}
	async function schedule(task: TaskDetailView) {
		const request = must(
			await app.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			}),
		);
		await app.book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: task.version,
			source: null,
			document,
			assignee: "scout",
			schedules: [due],
		});
		return request.id;
	}
	async function tick() {
		setSystemTime(new Date("2099-01-02T12:00Z"));
		try {
			await clock.tick();
			await clock.idle();
		} finally {
			setSystemTime();
		}
	}
	async function branch(source: TaskWorkSource, title = "linked branch") {
		const res = await http("tasks", {
			title,
			assignee: "scout",
			description: "draft",
			work: { source },
		});
		expect(res.status).toBe(200);
		return (await res.json()) as TaskDetailView;
	}
	async function pauseBeforeDispatch(task: TaskDetailView) {
		await schedule(task);
		const open = must(app.team.taskConversation);
		const submit = must(open.withSubmission);
		const before = app.turns.length;
		open.withSubmission = (speaker, manager, request, send) => {
			const startRun = must(manager.startRun);
			manager.startRun = async (key) => {
				const lease = await startRun(key);
				await app.book.changeStandingSchedule?.(task.id, 0, "pause");
				return lease;
			};
			return submit(speaker, manager, request, send);
		};
		try {
			await tick();
		} finally {
			open.withSubmission = submit;
		}
		const link = must((await app.book.get(task.id))?.sessions[0]);
		expect(await app.book.campaign?.(link.conversationId)).toBeUndefined();
		expect(app.turns).toHaveLength(before);
		const path = `tasks/${task.id}/sessions/${link.conversationId}`;
		expect(await (await http(`${path}/history`)).text()).toContain(document);
		expect(
			(await app.book.statusCards()).some((c) => c.taskId === task.id),
		).toBeTrue();
		return link.conversationId;
	}
	beforeAll(async () => {
		const start = spyOn(Scheduler.prototype, "start").mockImplementation(
			function (this: Scheduler) {
				clock = this;
			},
		);
		try {
			app = await bootHandoff({ campaigns: true, ownDatabase: true });
		} finally {
			start.mockRestore();
		}
		await app.team.createAgent(app.speaker, {
			name: "parent",
			displayName: "Parent",
			prompt: "Prepare a helper.",
			task: "make-reader",
		});
		await until(async () =>
			app.team.finishedHelpers(["parent"]).find((a) => a.name === "reader"),
		);
		room = agentRoomKey(app.surface, "reader");
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "private parent",
			principalId: app.owner,
		});
		await app.team.archiveHelpers(["reader"], "Owner");
		const archive = (await (
			await http("archive/history")
		).json()) as ArchivedHistoryView;
		const entry = must(archive.entries.find((e) => e.room === room));
		generation = entry.generation;
		const source: TaskWorkSource = {
			kind: "archive",
			room,
			generation,
			segment: entry.segment,
		};
		sourceURL = `archive/history/${encodeURIComponent(room)}?generation=${generation}&segment=${entry.segment}`;
		expect(await (await http(sourceURL)).text()).toContain("private parent");
		draft = (await branch(source)).id;
		const interrupted = await branch(source, hiddenTitle);
		prepared = interrupted.id;
		pausedId = await pauseBeforeDispatch(interrupted);
		const before = app.turns.length;
		const task = await branch(source);
		taskId = task.id;
		root = `tasks/${taskId}`;
		id = await schedule(task);
		await tick();
		expect(app.turns).toHaveLength(before + 1);
		const live = must(await app.book.get(task.id));
		conversation = must(live.sessions[0]).conversationId;
		expect(live.work?.initial).toBeUndefined();
		expect(await app.book.campaign?.(conversation)).toMatchObject({
			brief: { description: document },
		});
		await app.book.change(live, {
			kind: "edit",
			title: "linked branch",
			description: "changed manual brief",
		});
		expect((await http(`${root}/campaigns`)).status).toBe(200);
		expect(
			(await rest(app, "agents/reader", { who: "owner", method: "DELETE" }))
				.status,
		).toBe(200);
	}, 30000);
	afterAll(async () => app?.stop());
	test("removed source, another owner and both undispatched branches remain denied", async () => {
		for (const res of [
			await http(sourceURL),
			await http(root, undefined, "other"),
			await http(`${root}/campaigns`, undefined, "other"),
		])
			expect([403, 404]).toContain(res.status);
		const count = app.turns.length;
		for (const key of [prepared, draft]) {
			for (const suffix of ["", "/campaigns", "/standing"])
				expect([403, 404]).toContain(
					(await http(`tasks/${key}${suffix}`)).status,
				);
			const task = must(await app.book.get(key));
			expect([403, 404]).toContain(
				(
					await http(`tasks/${key}/start`, {
						version: task.version,
						assignmentVersion: task.assignmentVersion,
						requestId: crypto.randomUUID(),
					})
				).status,
			);
		}
		expect(app.turns).toHaveLength(count);
	});
	test("only the admitted branch remains on the board without its source", async () => {
		for (const suffix of ["", "&limit=10"]) {
			const board = await ok<TasksView>(
				await http(`tasks?query=linked%20branch${suffix}`),
			);
			expect(board.tasks.map((t) => `tasks/${t.id}`)).toEqual([root]);
			expect(board.tasks[0]?.work).toEqual({});
		}
	});
	test("owner can retrieve that exact scheduled result", async () => {
		expect(await ok(await http(`${root}/campaigns`))).toMatchObject({
			campaigns: [{ conversationId: conversation }],
		});
		expect(
			await ok(await http(`${root}/campaigns/${conversation}`)),
		).toMatchObject({ brief: { description: document } });
	});
	test("owner can pause and remove without a new dispatch", async () => {
		const count = app.turns.length;
		for (const action of ["pause", "remove"]) {
			const task = must(await app.book.get(taskId));
			await ok(await http(`${root}/standing`));
			await ok(
				await http(`${root}/standing/schedules/0/${action}`, {
					id,
					taskVersion: task.version,
				}),
			);
			if (action === "pause")
				expect((await app.book.standingSchedules?.(taskId))?.[0]?.paused).toBe(
					true,
				);
		}
		expect(await app.book.standingSchedules?.(taskId)).toEqual([]);
		expect(app.turns).toHaveLength(count);
	});
	test("the stale tab cannot retrieve the published handoff; the admitted child stays readable", async () => {
		const history = (task: string, cid: string) =>
			`tasks/${task}/sessions/${cid}/history`;
		const live = await http(history(taskId, conversation));
		expect(await live.text()).toContain(document);
		const hidden = await http(history(prepared, pausedId));
		expect(await hidden.text()).not.toContain(document);
		expect(hidden.status).toBe(404);
	});
	test("status omits the draft title and every id, not the admitted sibling", async () => {
		const card = must(
			(await app.book.statusCards({ requests: true })).find(
				(c) => c.taskId === prepared,
			),
		);
		for (const res of [
			await http("tasks/status"),
			await rest(app, "tasks/status", { who: "owner" }),
		]) {
			const snapshot = await ok<TaskStatusView>(res);
			expect(
				snapshot.cards.some((c) => c.conversationId === conversation),
			).toBeTrue();
			for (const canary of [
				hiddenTitle,
				prepared,
				pausedId,
				...(card.requestId ? [card.requestId] : []),
			])
				expect(JSON.stringify(snapshot)).not.toContain(canary);
		}
	});
	test("a hidden session cannot be used as the source of a new branch, with or without saved text", async () => {
		const source = { kind: "task", taskId: prepared, conversationId: pausedId };
		const message = must((await app.book.history(pausedId))?.messages[0]);
		const selection = { message: message.id, text: document };
		const before = await app.book.list();
		const codes: number[] = [];
		for (const work of [{ source }, { source, selection }])
			codes.push((await http("tasks", { work })).status);
		expect(codes).toEqual([404, 404]);
		expect(await app.book.list()).toEqual(before);
	});
	test("the stale tab cannot prepare or start a session, or dispatch the draft with ordinary speech", async () => {
		const task = must(await app.book.get(prepared));
		const path = `tasks/${task.id}/sessions`;
		const { version, assignmentVersion } = task;
		const count = app.turns.length;
		const prior = must(await app.book.history(pausedId));
		expect(prior.messages.map((m) => m.text)).toEqual([document]);
		const responses = [
			await http(path, { version, assignmentVersion }),
			await http(`${path}/${pausedId}/start`, { version, assignmentVersion }),
			await http(`${path}/${pausedId}/send`, {
				version,
				assignmentVersion,
				text: "from the stale tab",
				requestId: crypto.randomUUID(),
			}),
		];
		expect({
			turns: app.turns.length - count,
			messages: (await app.book.history(pausedId))?.messages.map((m) => m.text),
			admitted: !!(await app.book.campaign?.(pausedId)),
			responses: responses.map((r) => r.status),
		}).toEqual({
			turns: 0,
			messages: [document],
			admitted: false,
			responses: [404, 404, 404],
		});
		expect(await app.book.get(prepared)).toEqual(task);
	});
	async function paused(title: string, archive?: string, thread = false) {
		if (archive)
			await app.team.createAgent(app.speaker, {
				name: archive,
				displayName: archive,
				prompt: "Source.",
			});
		const parent = agentRoomKey(app.surface, archive ?? "guide");
		const key = thread
			? channelKey(app.surface, (await app.threads.open(parent, "source")).id)
			: parent;
		await app.log.append({
			room: key,
			kind: "owner",
			author: "Owner",
			text: "original",
			principalId: app.owner,
		});
		if (archive) await app.team.archive(undefined, archive);
		const entries = (
			(await (
				await http(archive ? "archive/history" : "tasks/sources")
			).json()) as ArchivedHistoryView
		).entries;
		const { segment, generation } = must(entries.find((e) => e.room === key));
		const draft = await branch(
			{ kind: archive ? "archive" : "room", room: key, segment, generation },
			title,
		);
		const cid = await pauseBeforeDispatch(draft);
		const task = must(await app.book.get(draft.id));
		const { version, assignmentVersion } = task;
		const path = `tasks/${task.id}/sessions/${cid}`;
		const requestId = crypto.randomUUID();
		const send = (text: string) =>
			http(`${path}/send`, { text, version, assignmentVersion, requestId });
		return { key, parent, task, cid, path, send, requestId };
	}
	draftReadRaces({
		host: () => app,
		paused,
		http,
		document,
		branch,
		schedule,
		tick,
	});
	finalSourceRaces({
		host: () => app,
		sibling: () => conversation,
		paused,
		http,
		document,
		chain: async (source) => pauseBeforeDispatch(await branch(source)),
	});
	test("a stale resume cannot reopen a completed draft", async () => {
		const { key, task, path, cid, requestId } = await paused("before resume");
		const closed = await app.book.change(task, { kind: "complete" });
		const prior = await app.book.history(cid);
		const before = app.turns.length;
		app.controls.hide = key;
		try {
			const result = await http(`${path}/resume`, {
				version: closed.version,
				assignmentVersion: closed.assignmentVersion,
				requestId,
				text: "do not reopen",
			});
			expect({
				status: result.status,
				turns: app.turns.length - before,
				admitted: !!(await app.book.campaign?.(cid)),
				state: (await app.book.get(task.id))?.status,
			}).toEqual({
				status: 404,
				turns: 0,
				admitted: false,
				state: "completed",
			});
			expect(await app.book.history(cid)).toEqual(prior);
		} finally {
			delete app.controls.hide;
		}
	});
	for (const what of ["history", "file", "status"]) {
		test(`withhold ${what} when an authorized source disappears during the read`, async () => {
			const { key, task, cid, path } = await paused(`draft ${what}`);
			const bytes = "saved file — not for delivery";
			await app.host.seedTaskTurn(app.owner, cid, "stored input", {
				ok: true,
				text: "stored reply",
				files: [{ name: "private.txt", data: new TextEncoder().encode(bytes) }],
			});
			const prior = must(await app.book.history(cid));
			const file = must(prior.messages.at(-1)?.files[0]).id;
			const read = () =>
				what === "file"
					? rest(app, `${path}/files/${file}`, { who: "owner" })
					: http(what === "status" ? "tasks/status" : `${path}/history`);
			const token =
				what === "file" ? bytes : what === "status" ? task.id : "stored reply";
			expect(await (await read()).text()).toContain(token);
			const owner = app.ledger.forOwner;
			app.ledger.forOwner = (speaker) => {
				const book = owner(speaker);
				const { list, history, historyFile } = book;
				const hide = <T>(value: T) => {
					app.controls.hide = key;
					return value;
				};
				if (what === "file")
					book.historyFile = async (...args) =>
						hide(await historyFile(...args));
				else if (what === "history")
					book.history = async (...args) => hide(await history(...args));
				else book.list = async (...args) => hide(await list(...args));
				return book;
			};
			try {
				const result = await read();
				expect(app.controls.hide).toBe(key);
				expect(await result.text()).not.toContain(token);
				expect(result.status).toBe(what === "status" ? 200 : 404);
				expect(await app.book.history(cid)).toEqual(prior);
				expect(await app.book.campaign?.(cid)).toBeUndefined();
			} finally {
				app.ledger.forOwner = owner;
				delete app.controls.hide;
			}
		});
	}
	for (const phase of [
		"queue",
		"input",
		"history writer",
		"dispatch transaction",
		"transaction exclusion",
		"publication",
		"last assignment",
		"last exclusion",
	] as const) {
		test(`revocation at ${phase} cannot admit ordinary speech; retain only committed input`, async () => {
			const names: Partial<Record<typeof phase, string>> = {
				"last assignment": "late",
				input: "early",
				"history writer": "writer",
				"dispatch transaction": "dispatch",
			};
			const archive = names[phase];
			const { key, task, cid, send } = await paused(`during ${phase}`, archive);
			const before = app.turns.length;
			const open = must(app.team.taskConversation);
			const submit = must(open.withSubmission);
			let crossed = false;
			open.withSubmission = (speaker, manager, request, run) => {
				const start = must(manager.startRun),
					resolve = manager.resolveSession;
				let published = false;
				let resolved = 0;
				// Even an extra asynchronous check after assignment cannot pin the source
				// through a wait for the input or dispatch transaction's task lock.
				if (phase === "history writer") {
					const save = must(taskHistoryWriter(manager));
					bindTaskHistory(manager, async (input) => {
						await app.team.remove(must(archive));
						crossed = true;
						return save(input);
					});
				}
				if (
					phase === "dispatch transaction" ||
					phase === "transaction exclusion"
				) {
					const check = must(request.checkSession);
					request.checkSession = async (tx) => {
						if (published && !crossed) {
							if (phase === "transaction exclusion") app.controls.hide = key;
							else await app.team.remove(must(archive));
							crossed = true;
						}
						return check(tx);
					};
				}
				manager.startRun = async (id) => {
					const lease = await start(id);
					published = true;
					if (phase === "publication") {
						app.controls.hide = key;
						crossed = true;
					}
					return lease;
				};
				manager.resolveSession = async (id) => {
					const live = await resolve(id);
					if (!crossed && live && id === cid) {
						// The Web route resolves, then open, the queued speaker and the pre-append assignment.
						resolved++;
						if (
							phase === "queue" ||
							(phase === "last exclusion" && published)
						) {
							app.controls.hide = key;
							crossed = true;
						}
						if (
							archive &&
							(phase === "input"
								? resolved === 4 && !published
								: phase === "last assignment" && published)
						) {
							await app.team.remove(archive);
							crossed = true;
						}
					}
					return live;
				};
				return submit(speaker, manager, request, run);
			};
			try {
				const result = await send("owner's question");
				expect(crossed).toBeTrue();
				expect({
					status: result.status,
					turns: app.turns.length - before,
					admitted: !!(await app.book.campaign?.(cid)),
					history: (await app.book.history(cid))?.messages.map((m) => m.text),
				}).toEqual({
					status: 404,
					turns: 0,
					admitted: false,
					history:
						phase === "queue" || phase === "input" || phase === "history writer"
							? [document]
							: [document, "owner's question"],
				});
				expect(await result.text()).not.toContain(cid);
				expect(await app.book.get(task.id)).toEqual(task);
				expect((await http(`tasks/${task.id}`)).status).toBe(404);
			} finally {
				open.withSubmission = submit;
				delete app.controls.hide;
			}
		});
	}
	test("an exact Stop still cancels a published request after draft source loss, without revealing a receipt", async () => {
		const { key, task, cid, path, send, requestId } =
			await paused("before admission");
		const open = must(app.team.taskConversation);
		const submit = must(open.withSubmission);
		const count = app.turns.length;
		const stopped: unknown[] = [];
		open.withSubmission = (speaker, manager, request, run) => {
			const start = must(manager.startRun);
			manager.startRun = async (id) => {
				const lease = await start(id);
				app.controls.hide = key;
				for (const target of [crypto.randomUUID(), requestId]) {
					const res = await http(`${path}/stop`, {
						assignmentVersion: task.assignmentVersion,
						requestId: target,
					});
					stopped.push(await res.json());
				}
				return lease;
			};
			return submit(speaker, manager, request, run);
		};
		try {
			const response = await send("preserve this input");
			expect(stopped).toEqual([{ stopped: false }, { stopped: true }]);
			expect(response.status).toBe(404);
			expect(await response.text()).not.toContain(cid);
			expect(app.turns).toHaveLength(count);
			expect(await app.book.campaign?.(cid)).toBeUndefined();
			expect(
				(await app.book.history(cid))?.messages.map((m) => m.text),
			).toEqual([document, "preserve this input"]);
		} finally {
			open.withSubmission = submit;
			delete app.controls.hide;
		}
	});
	test("ordinary speech with a live source admits the paused branch; only the exact request can stop it after source loss", async () => {
		const { key, task, cid, path, send, requestId } =
			await paused("valid branch");
		const count = app.turns.length;
		const running = send("hold-open");
		const channel = `agenttask:${cid}`;
		try {
			await until(async () => app.pending.has(channel) || undefined);
			expect(await app.book.campaign?.(cid)).toMatchObject({
				opening: { text: "hold-open", role: "user" },
			});
			app.controls.hide = key;
			const stop = (id: string, who = "owner") =>
				http(
					`${path}/stop`,
					{ assignmentVersion: task.assignmentVersion, requestId: id },
					who,
				);
			expect((await stop(requestId, "other")).status).toBe(404);
			expect(await ok(await stop(crypto.randomUUID()))).toEqual({
				stopped: false,
			});
			expect(await ok(await stop(requestId))).toEqual({ stopped: true });
			expect(await ok(await running)).toMatchObject({ status: "stopped" });
			expect(app.stops.at(-1)).toBe(channel);
			expect(app.turns.length - count).toBe(1);
			expect(await (await http(`${path}/history`)).text()).toContain(
				"hold-open",
			);
			expect(
				await ok(
					await http(`${path}/send`, {
						version: task.version,
						assignmentVersion: task.assignmentVersion,
						text: "continue",
					}),
				),
			).toMatchObject({ status: "answered" });
			expect(app.turns.length - count).toBe(2);
		} finally {
			delete app.controls.hide;
			app.pending.get(channel)?.({ ok: true, text: "cleanup" });
			await running;
		}
	});
	test("scheduled outing does not consume or bypass first manual confirmation", async () => {
		const task = await ok<TaskDetailView>(await http(root));
		expect(task.work).toEqual({});
		expect(task.standingReview).toBeString();
		const input = () => ({
			requestId: crypto.randomUUID(),
			version: task.version,
			assignmentVersion: task.assignmentVersion,
		});
		const count = app.turns.length;
		expect((await http(`${root}/start`, input())).status).toBe(409);
		expect(app.turns).toHaveLength(count);
		await ok(
			await http(`${root}/start`, {
				...input(),
				confirmStandingOnce: task.standingReview,
			}),
		);
		expect(app.turns).toHaveLength(count + 1);
		expect(app.turns.at(-1)?.text).toEndWith("changed manual brief");
	});
});
