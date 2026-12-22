import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
	agentRoomKey,
	channelKey,
	type LedgerTask,
	type TurnRequest,
} from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import {
	type ArchivedHistoryView,
	type ArchivedSegment,
	START_OVER_TEXT,
	type TaskDetailView,
	type TaskTurnView,
} from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import {
	bootHandoff,
	bootLogin,
	verifyDelivery,
} from "../testing/work-handoff-host.ts";

type Revision = Pick<LedgerTask, "id" | "version" | "assignmentVersion">;
const versionOf = ({ version, assignmentVersion }: Revision) => ({
	version,
	assignmentVersion,
});
const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});
const path = ({ id }: Revision) => `tasks/${id}`;
const start = (task: Revision) => `${path(task)}/start`;
const input = (task: Revision, requestId = crypto.randomUUID()) => ({
	...versionOf(task),
	requestId,
});
const document = "  yes\n\nconfirmed text 🎯 \t";
const secret = "source-private";
const selected = "excerpt 🪶";
const privateText = `unselected-left ${selected} ${secret}`;
const draft = {
	title: "owner-title",
	description: document,
	assignee: "guide",
	work: {},
};
const headers = (owner: string) => ({
	"x-task-principal": encodeURIComponent(owner),
});

async function response<T>(res: Response): Promise<T> {
	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toContain("no-store");
	return (await res.json()) as T;
}
async function denied(res: Response, statuses = [403, 404]) {
	expect(statuses).toContain(res.status);
	const body = await res.text();
	for (const value of [
		secret,
		selected,
		"unselected-left",
		"owner-title",
		"confirmed text",
		"private error",
	])
		expect(body).not.toContain(value);
}

describeDb("confirmed work through the owner's web API", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	beforeAll(async () => {
		app = await bootHandoff({ ownDatabase: true });
	}, 30_000);
	afterEach(() => {
		delete app.controls.hide;
		delete app.controls.verify;
		delete app.controls.onGate;
		delete app.controls.blocked;
	});
	afterAll(async () => app?.stop());
	function http(url: string, body?: unknown, who = "owner") {
		return rest(app, url, {
			who,
			headers: headers(app.principal(who)),
			...(body !== undefined && post(body)),
		});
	}
	async function detail(url: string, body?: unknown) {
		return response<TaskDetailView>(await http(url, body));
	}
	const create = (body: unknown = draft) => detail("tasks", body);
	const change = (task: Revision, change: object) =>
		detail(path(task), { version: task.version, change });
	const confirm = (task: Revision, requestId = crypto.randomUUID()) =>
		http(start(task), input(task, requestId));
	const open = async (task: Revision) =>
		response<TaskTurnView>(await confirm(task));
	const roomKey = (name: string) => agentRoomKey(app.surface, name);
	const append = (room: string, text = privateText) =>
		app.log.append({
			room,
			text,
			author: "Owner",
			kind: "owner",
			principalId: app.owner,
			files: [
				{
					id: crypto.randomUUID(),
					name: "private-image.png",
					type: "image/png",
					size: 42,
				},
			],
		});
	async function locate(
		kind: "room" | "archive",
		room: string,
		segment: number,
	) {
		const url = kind === "room" ? "tasks/sources" : "archive/history";
		const list = await response<ArchivedHistoryView>(await http(url));
		const entry = list.entries.find(
			(e) => e.room === room && e.segment === segment,
		);
		if (!entry) throw new Error(`missing ${kind} source: ${room}/${segment}`);
		return { kind, room, generation: entry.generation, segment };
	}
	function readURL(source: ArchivedSegment & { kind: string }) {
		const route = source.kind === "room" ? "tasks/sources" : "archive/history";
		return `${route}/${encodeURIComponent(source.room)}?generation=${source.generation}&segment=${source.segment}`;
	}
	async function received(
		turn: TurnRequest | undefined,
		task: Revision,
		canaries: string[],
	) {
		await verifyDelivery(app, turn, task.id, document, [
			...canaries,
			secret,
			selected,
			"private-image.png",
			"owner-title",
			"unselected-left",
		]);
	}

	test("a draft can wait unassigned; simultaneous confirmations deliver one exact edited revision, never the other fields", async () => {
		const before = app.turns.length;
		const first = await create({ work: {}, description: secret });
		expect(first).toMatchObject({ work: {}, sessions: [], assignee: null });
		await denied(await confirm(first), [400, 409]);
		const old = await change(first, {
			kind: "assign",
			agent: "guide",
			handoff: "hidden handoff",
		});
		const edited = await change(old, {
			kind: "edit",
			title: draft.title,
			description: document,
		});
		const current = await change(edited, {
			kind: "progress",
			text: "hidden progress",
		});
		expect(await detail(path(first))).toEqual(current);
		await denied(await confirm(old), [409]);
		await denied(
			await http(`${path(current)}/sessions`, versionOf(current)),
			[409],
		);
		expect(app.turns).toHaveLength(before);
		const replies = await Promise.all([confirm(current), confirm(current)]);
		expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
		const receipt = await response<TaskTurnView>(
			replies.find((r) => r.ok) as Response,
		);
		expect(receipt).toEqual({
			session: expect.any(Object),
			version: current.version + 1,
			status: "answered",
		});
		const { conversationId } = receipt.session;
		const started = await detail(path(first));
		const work = {
			initial: {
				...versionOf(current),
				agent: "guide",
				document,
				conversationId,
			},
		};
		expect(started).toMatchObject({ work, sessions: [receipt.session] });
		expect(
			(
				await response<{ tasks: unknown[] }>(
					await http(`tasks?query=${draft.title}`),
				)
			).tasks,
		).toContainEqual(expect.objectContaining({ id: first.id, work }));
		expect(
			(await app.book.history(conversationId))?.messages.map((m) => [
				m.role,
				m.text,
			]),
		).toEqual([
			["handoff", document],
			["assistant", "done"],
		]);
		await denied(await confirm(started), [409]);
		expect(app.turns).toHaveLength(before + 1);
		await received(app.turns[before], current, [
			"hidden handoff",
			"hidden progress",
		]);
	});

	test("an A-B-A reassignment invalidates both the revision and the former assignment; new fields cannot override confirmation", async () => {
		const first = await create();
		const next = await change(first, { kind: "assign", agent: "scout" });
		const current = await change(next, { kind: "assign", agent: "guide" });
		const before = app.turns.length;
		for (const task of [
			first,
			{ ...current, assignmentVersion: first.assignmentVersion },
		])
			await denied(await confirm(task), [409]);
		for (const extra of [
			{ text: "forged" },
			{ assignee: "scout" },
			{ work: {} },
			{ confirmed: true },
			{ requestId: undefined },
			{ requestId: "malformed" },
			{ version: 0 },
			{ assignmentVersion: 1.1 },
		])
			await denied(
				await http(start(current), { ...input(current), ...extra }),
				[400],
			);
		for (const who of ["other", "admin", ""])
			await denied(await http(start(current), input(current), who));
		for (const options of [
			{ origin: null },
			{ origin: "https://invalid.test" },
			{ headers: headers(app.principal("other")) },
			{ headers: {} },
		])
			await denied(
				await rest(app, start(current), {
					...post(input(current)),
					headers: headers(app.owner),
					...options,
				}),
			);
		expect((await app.book.get(first.id))?.sessions).toEqual([]);
		expect(app.turns).toHaveLength(before);
	});

	test("old and live segments and a dismissed read-only thread can branch without changing the source", async () => {
		const room = roomKey("scout");
		const old = await append(room);
		const later = await append(room, `later ${selected}`);
		const initial = await locate("room", room, old.id);
		await app.log.append({
			room,
			kind: "system",
			author: "Host",
			text: START_OVER_TEXT,
		});
		const live = await append(room);
		const thread = await app.threads.open(room, "private thread title");
		const child = await append(channelKey(app.surface, thread.id));
		await app.threads.close(thread.id);
		await app.threads.dismiss(thread.id);
		for (const [source, message] of [
			[initial, later.id],
			[await locate("room", room, live.id), live.id],
			[await locate("room", child.room, child.id), child.id],
		] as const) {
			const original = await (await http(readURL(source))).text();
			const task = await create({
				...draft,
				work: { source, selection: { message, text: selected } },
			});
			expect(task).toMatchObject({ work: { source }, sessions: [] });
			expect((await app.book.get(task.id))?.work).toEqual({
				source: JSON.stringify(source),
			});
			const before = app.turns.length;
			await open(task);
			expect(app.turns).toHaveLength(before + 1);
			await received(app.turns[before], task, [
				source.room,
				source.generation,
				"private thread title",
			]);
			expect(await (await http(readURL(source))).text()).toEqual(original);
		}
		for (const [source, message, text] of [
			[initial, live.id, selected],
			[initial, old.id, "not present"],
			[{ ...initial, generation: "0".repeat(64) }, old.id, selected],
			[{ ...initial, segment: later.id }, later.id, selected],
		] as const)
			await denied(
				await http("tasks", {
					...draft,
					work: { source, selection: { message, text } },
				}),
			);
	});

	test("a configured reader can start blank or edit a selection from an archived knight and helper without restoring either", async () => {
		await app.team.createAgent(app.speaker, {
			name: "parent",
			displayName: "Parent",
			prompt: "Prepare a helper.",
			task: "make-reader",
		});
		await until(async () =>
			app.team.finishedHelpers(["parent"]).find((a) => a.name === "reader"),
		);
		for (const name of ["old", "reader"]) {
			const room = roomKey(name);
			await app.log.append({
				room,
				kind: "system",
				author: "Host",
				text: START_OVER_TEXT,
			});
			const hit = await append(room);
			if (name === "old") await app.team.archive(undefined, name);
			else await app.team.archiveHelpers([name], "Owner");
			const source = await locate("archive", room, hit.id);
			const before = app.turns.length;
			const original = await (await http(readURL(source))).text();
			const work = { source, selection: { message: hit.id, text: selected } };
			await denied(await http("tasks", { work }, "other"));
			await denied(
				await http("tasks", {
					work: { ...work, source: { ...source, kind: "room" } },
				}),
			);
			const blank = await create({ work: { source }, assignee: "guide" });
			expect(blank.description).toBe("");
			await denied(await confirm(blank), [400]);
			const copy = await create({ ...draft, description: selected, work });
			expect(copy.description).toBe(selected);
			const task = await change(copy, {
				kind: "edit",
				title: draft.title,
				description: document,
			});
			expect(app.turns).toHaveLength(before);
			await open(task);
			await received(app.turns[before], task, [room, source.generation]);
			expect(app.turns).toHaveLength(before + 1);
			expect(app.directory.agent(name)?.status).toBe("archived");
			expect(await (await http(readURL(source))).text()).toEqual(original);
		}
	}, 20_000);

	test("an archived ledger selection belongs to one owner, task and session, even on a later page (seed 91)", async () => {
		let seed = 91;
		const fields = ["\n", "🍀", "'", "\t", "\\", "\u4e2d", "%_", "\u0301"].map(
			(s) => {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				return `private-${seed}-${s}`;
			},
		);
		const prior = await app.book.create({
			title: fields[0] ?? secret,
			description: fields[1] ?? secret,
			assignee: "scout",
		});
		const linked = await app.book.change(prior, { kind: "newSession" });
		const second = await app.book.change(linked, { kind: "newSession" });
		const [first, other] = second.sessions;
		if (!first || !other) throw new Error("expected both conversations");
		const { conversationId } = first;
		for (let i = 0; i < 26; i++)
			await app.host.seedTaskTurn(
				app.owner,
				conversationId,
				fields[i % 8] ?? secret,
				{
					ok: true,
					text: i === 25 ? privateText : secret,
					files: [{ name: "private-image.png", data: new Uint8Array([7]) }],
				},
			);
		const old = await app.book.change(second, { kind: "archive" });
		const source = { kind: "task", taskId: old.id, conversationId };
		const next = (await app.book.history(conversationId, { limit: 50 }))?.next;
		if (!next) throw new Error("expected history continuation");
		const page = await app.book.history(conversationId, { after: next });
		const hit = page?.messages.at(-1);
		const file = hit?.files[0];
		if (!hit || !file) throw new Error("missing old message");
		const selection = { message: hit.id, text: selected };
		const work = { source, selection };
		const before = app.turns.length;
		for (const invalid of [
			{ ...source, conversationId: other.conversationId },
			{ ...source, taskId: crypto.randomUUID() },
		])
			await denied(
				await http("tasks", { work: { source: invalid, selection } }),
			);
		await denied(await http("tasks", { work }, "other"));
		await denied(
			await http("tasks", {
				work: { source, selection: { ...selection, text: file.name } },
			}),
		);
		const task = await create({ ...draft, work });
		expect(task).toMatchObject({ work: { source }, description: document });
		const result = await open(task);
		await received(app.turns[before], task, [
			...fields,
			source.taskId,
			conversationId,
			file.id,
		]);
		expect(
			await app.book.historyFile(result.session.conversationId, file.id),
		).toBeUndefined();
		expect(await app.book.get(old.id)).toEqual(old);
		expect(await app.book.history(conversationId, { after: next })).toEqual(
			page,
		);
	});

	test("rejects untrusted locators, oversized UTF-8, malformed selection and attempts to inject an opening before storage", async () => {
		const source = {
			kind: "room",
			room: roomKey("scout"),
			generation: "a".repeat(64),
			segment: 1,
		};
		const count = (await app.book.list()).length;
		for (const work of [
			null,
			[],
			{ initial: {} },
			{ source: JSON.stringify(source) },
			{ source: { ...source, title: secret } },
			{ source: { ...source, room: "\u8336".repeat(3000) } },
			{ source: { ...source, segment: 0 } },
			{ source: { ...source, generation: "x" } },
			{ source: { kind: "task", taskId: secret, conversationId: "1" } },
			{ selection: { message: 1, text: selected } },
			{ source, selection: { message: 1, text: "" } },
			{ source, selection: { message: 1, text: "\ud800" } },
			{ source, selection: { message: 1, text: selected, files: [] } },
		])
			await denied(await http("tasks", { ...draft, work }), [400]);
		expect((await app.book.list()).length).toBe(count);
	});

	test("the board, edit, stale confirmation and dispatch revalidate the source; a lost source does not remove a started branch", async () => {
		const msg = await append(roomKey("guide"));
		const source = await locate("room", msg.room, msg.id);
		const body = { ...draft, work: { source } };
		const done = await create(body);
		await open(done);
		const first = await create(body);
		const current = await change(first, {
			kind: "edit",
			title: draft.title,
			description: "revised-private",
		});
		const before = app.turns.length;
		app.controls.hide = source.room;
		for (const refused of [
			await http("tasks", body),
			await http(path(first)),
			await confirm(first),
			await confirm(current),
			await http(path(current), {
				version: current.version,
				change: { kind: "assign", agent: "scout" },
			}),
		])
			await denied(refused);
		expect(
			await response<unknown>(await http("tasks?query=revised-private")),
		).toMatchObject({ tasks: [] });
		const opened = await detail(path(done));
		expect(opened).toMatchObject({ work: { initial: { document } } });
		expect(JSON.stringify(opened)).not.toContain(source.generation);
		expect((await app.book.get(first.id))?.version).toBe(current.version);
		expect(app.turns).toHaveLength(before);
	});

	test("a verifier switch and an uncached required step overrule a previously accepted revision", async () => {
		const task = await create();
		const before = app.turns.length;
		app.controls.blocked = true;
		await denied(await confirm(task));
		delete app.controls.blocked;
		let checked = 0;
		app.controls.verify = async () => (++checked > 1 ? "other" : "owner");
		await denied(await confirm(task));
		expect(checked).toBeGreaterThan(1);
		expect((await app.book.get(task.id))?.sessions).toEqual([]);
		expect(app.turns).toHaveLength(before);
	});

	for (const interrupt of ["stop", "revocation"] as const) {
		test(`${interrupt} during preparation leaves a single recoverable link with no delivery or legacy replay`, async () => {
			const thread = await app.threads.open(roomKey("guide"), interrupt);
			const msg = await append(channelKey(app.surface, thread.id));
			const source = await locate("room", msg.room, msg.id);
			const task = await create({ ...draft, work: { source } });
			const requestId = crypto.randomUUID();
			let reached = false;
			const before = app.turns.length;
			app.controls.verify = async (request) => {
				if (reached || !request.url.endsWith("/start")) return;
				const opening = (await app.book.get(task.id))?.work?.initial;
				if (!opening) return;
				reached = true;
				if (interrupt === "revocation") app.controls.hide = source.room;
				else {
					const stop = `${path(task)}/sessions/${opening.conversationId}/stop`;
					const res = await http(stop, {
						assignmentVersion: task.assignmentVersion,
						requestId,
					});
					expect(await res.json()).toEqual({ stopped: true });
				}
			};
			const result = await confirm(task, requestId);
			expect(reached).toBe(true);
			if (interrupt === "revocation") await denied(result);
			else
				expect(await response<TaskTurnView>(result)).toMatchObject({
					status: "stopped",
				});
			delete app.controls.hide;
			const current = await detail(path(task));
			const id = current.sessions[0]?.conversationId;
			if (!id) throw new Error("expected a committed link");
			expect(current).toMatchObject({
				work: { initial: { conversationId: id, document } },
			});
			expect(current.sessions).toHaveLength(1);
			await denied(await confirm(task, requestId), [409]);
			await denied(await confirm(current), [409]);
			const route = `${path(task)}/sessions/${id}`;
			await denied(await http(`${route}/start`, input(current)), [409]);
			expect((await app.book.history(id))?.messages).toEqual([]);
			expect(app.turns).toHaveLength(before);
			expect(
				await response<TaskTurnView>(
					await http(`${route}/send`, {
						...input(current),
						text: "manual continuation",
					}),
				),
			).toMatchObject({ status: "answered" });
		});
	}

	test("after publication, a revoked grant prevents dispatch and hides the waiting receipt", async () => {
		const task = await create();
		const before = app.turns.length;
		const off = await app.book.onStatusChange(() => {
			app.controls.blocked = true;
		});
		try {
			await denied(await confirm(task));
			expect(app.controls.blocked).toBe(true);
			expect(app.turns).toHaveLength(before);
		} finally {
			off();
		}
	});

	test("an in-flight delivery stops only by the right principal, assignment, link and exact request id", async () => {
		const task = await create({ ...draft, description: "hold-open" });
		const requestId = crypto.randomUUID();
		const running = confirm(task, requestId);
		const before = app.stops.length;
		try {
			const current = await until(async () => {
				const live = await app.book.get(task.id);
				const target = live?.work?.initial;
				if (target && app.pending.has(`agenttask:${target.conversationId}`))
					return target;
			});
			const route = `${path(task)}/sessions/${current.conversationId}/stop`;
			const stop = { assignmentVersion: current.assignmentVersion, requestId };
			await denied(await http(route, stop, "other"));
			await denied(
				await http(route, { ...stop, assignmentVersion: 999 }),
				[409],
			);
			for (const stale of [undefined, crypto.randomUUID()])
				expect(
					await response<unknown>(
						await http(route, { ...stop, requestId: stale }),
					),
				).toEqual({ stopped: false });
			expect(app.stops).toHaveLength(before);
			expect(await response<unknown>(await http(route, stop))).toEqual({
				stopped: true,
			});
			expect(await response<TaskTurnView>(await running)).toMatchObject({
				status: "stopped",
			});
			expect(app.stops.slice(before)).toEqual([
				`agenttask:${current.conversationId}`,
			]);
		} finally {
			for (const finish of app.pending.values())
				finish({ ok: true, text: "cleanup" });
			await running;
		}
	});
});

describeDb("confirmed work with a web login", () => {
	test("OIDC requires the original live session, including principal and linked actor, before confirming", async () => {
		const app = await bootLogin();
		try {
			const sessions = new WebSessions(app.host.context.database(), {
				days: 1,
			});
			const login = async (principal = app.owner) => {
				const { token } = await sessions.create(app.actor("owner"), principal);
				return {
					token,
					headers: {
						...headers(app.owner),
						cookie: `__Secure-rt_session=${token}`,
					},
				};
			};
			const user = await login();
			const task = await response<TaskDetailView>(
				await rest(app, "tasks", { headers: user.headers, ...post(draft) }),
			);
			const mismatch = await login(app.principal("other"));
			await denied(
				await rest(app, start(task), {
					headers: mismatch.headers,
					...post(input(task)),
				}),
				[401, 403, 404],
			);
			app.controls.onGate = async () => {
				delete app.controls.onGate;
				await sessions.end(user.token);
			};
			await denied(
				await rest(app, start(task), {
					headers: user.headers,
					...post(input(task)),
				}),
				[401, 403, 404],
			);
			expect(app.turns).toEqual([]);
			expect((await app.book.get(task.id))?.sessions).toEqual([]);
			const fresh = await login();
			expect(
				(
					await rest(app, start(task), {
						headers: fresh.headers,
						...post(input(task)),
					})
				).status,
			).toBe(200);
			expect(app.turns).toHaveLength(1);
		} finally {
			await app.stop();
		}
	}, 30_000);
});
