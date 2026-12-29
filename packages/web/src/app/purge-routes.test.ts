import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { AGENTS, agentRoomKey, channelKey, groupRoomKey } from "pi-roundtable";
import { describeDb, partial } from "pi-roundtable/testing";
import {
	type RoomFile,
	type RoomMessage,
	START_OVER_TEXT,
	type TasksView,
	type WorkSourcesView,
} from "../api-types.ts";
import { until } from "../testing/app-fixture.ts";
import { Client, rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";
import { FileDir } from "./files.ts";
import { type PurgeHost, SegmentPurge } from "./segment-purge.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
type Link = { room: string; generation: string; segment: number };

const TABLES = [
	"agent_group_messages",
	"approval_operations",
	"ledger_events",
	"ledger_tasks",
	"web_connector_add_requests",
	"web_pocket_links",
	"web_push_deliveries",
	"web_push_outbox",
	"web_purged_segments",
	"web_room_block_answers",
	"web_room_cards",
	"web_room_messages",
	"web_room_resets",
	"web_space_runs",
	"web_threads",
	"schedules",
];

describeDb("deleting for good through the owner's web API", () => {
	let app: App;
	let files: FileDir;
	const sql = () => app.host.context.database();
	beforeAll(async () => {
		app = await bootHandoff({ ownDatabase: true, purge: true });
		files = new FileDir(join(app.root, "web", "files"));
	}, 30_000);
	afterEach(() => {
		app.controls = Object.assign(app.controls, {
			hide: undefined,
			verify: undefined,
			broken: undefined,
			blocked: undefined,
		});
		app.discarded.length = 0;
	});
	afterAll(async () => app?.stop());

	const send = (
		method: string,
		url: string,
		body?: unknown,
		{ who = "owner", ...init }: { who?: string; origin?: string | null } = {},
	) =>
		rest(app, url, {
			method,
			who,
			headers: {
				"x-task-principal": encodeURIComponent(app.principal(who)),
			},
			...(body !== undefined && { body: JSON.stringify(body) }),
			...init,
		});
	async function read<T>(url: string, who = "owner"): Promise<T> {
		const res = await send("GET", url, undefined, { who });
		expect(res.status).toBe(200);
		return res.json() as Promise<T>;
	}
	const detail = ({ room, generation, segment }: Link) =>
		`tasks/sources/${encodeURIComponent(room)}?generation=${generation}&segment=${segment}`;
	const list = async (who?: string) =>
		(await read<WorkSourcesView>("tasks/sources", who)).entries;
	async function find(id: number, who?: string) {
		const entry = (await list(who)).find((one) => one.segment === id);
		if (!entry) throw new Error(`segment ${id} is not listed`);
		return entry;
	}
	async function dump() {
		const all: Record<string, string[]> = {};
		for (const table of TABLES) {
			const rows: { row: string }[] =
				await sql()`SELECT to_jsonb(t)::text AS row FROM ${sql()(table)} t ORDER BY 1`;
			all[table] = rows.map(({ row }) => row);
		}
		return all;
	}
	async function refused(run: () => Promise<Response>, status: number) {
		const before = await dump();
		const res = await run();
		expect(res.status).toBe(status);
		expect(await dump()).toEqual(before);
		expect(app.discarded).toEqual([]);
		// The sign-in refuses in plain text, the API in JSON.
		const body = await res.text();
		return body.startsWith("{") ? String(JSON.parse(body).error) : body;
	}

	/** One conversation of a room with a row in every place that keeps something of it. */
	async function conversation(room: string, name: string, shared?: RoomFile) {
		const file = files.put(`${name}.txt`, "text/plain", Buffer.from(name));
		const first = await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: `${name} question`,
			files: shared ? [file, shared] : [file],
		});
		const reply = await app.log.append({
			room,
			kind: "agent",
			agent: "guide",
			author: "Guide",
			text: `${name} answer`,
		});
		await app.log.answers.take(room, reply.id, 0, [["note", name]], app.owner);
		const at = new Date().toISOString();
		await sql()`INSERT INTO web_room_cards (prompt_id, room, opened_at, closed_at, outcome, frame)
			VALUES (${`card-${name}`}, ${room}, ${at}, ${at}, 'answered', ${{ id: `card-${name}`, at }}::jsonb)`;
		const [push] =
			await sql()`INSERT INTO web_push_outbox (kind, tag, principal_id, open, urgency, body, done_at)
			VALUES ('reply', ${room}, ${app.owner}, '/', 'normal', ${name}, now()) RETURNING id`;
		await sql()`INSERT INTO web_push_deliveries (outbox_id, transport, result) VALUES (${push.id}, ${name}, 'sent')`;
		await sql()`INSERT INTO web_connector_add_requests (id, name, description, conversation, requested_by, expires_at)
			VALUES (${`add-${name}`}, ${name}, ${name}, ${room}, 'guide', now())`;
		await sql()`INSERT INTO approval_operations (ref, generation, control_id, source, source_version, scope_id, binding, expires_at, phase)
			VALUES (${crypto.randomUUID()}, ${crypto.randomUUID()}, ${crypto.randomUUID()}, ${name}, 1, ${room},
			${JSON.stringify({ heldAt: Date.now(), name })}, now(), 'expired')`;
		const thread = await app.threads.open(room, `thread of ${name}`);
		const inThread = await app.log.append({
			room: channelKey(app.surface, thread.id),
			kind: "agent",
			author: "Guide",
			text: "work apart",
		});
		// Stamps are compared in milliseconds; a person's restart is never this close.
		await Bun.sleep(5);
		return { first, reply, file, inThread: inThread.id };
	}
	async function restart(room: string): Promise<RoomMessage> {
		const line = await app.log.append({
			room,
			kind: "system",
			author: "App",
			text: START_OVER_TEXT,
		});
		await Bun.sleep(5);
		return line;
	}

	test("one of three conversations goes with everything kept only for it, the others stay as they were", async () => {
		const room = agentRoomKey(app.surface, "guide");
		const shared = files.put("shared.txt", "text/plain", Buffer.from("both"));
		const one = await conversation(room, "alpha");
		await restart(room);
		const two = await conversation(room, "bravo", shared);
		const link = await find(two.first.id);
		const drafts = [];
		for (const who of ["owner", "other"]) {
			const { room, generation, segment } = link;
			const made = await send(
				"POST",
				"tasks",
				{
					title: "branch",
					description: "my own words",
					work: { source: { kind: "room", room, generation, segment } },
				},
				{ who },
			);
			expect(made.status).toBe(200);
			drafts.push({ who, id: ((await made.json()) as { id: string }).id });
		}
		await restart(room);
		const three = await conversation(room, "charlie", shared);
		const before = await dump();
		const socket = await Client.open(app, "owner");
		if (!socket) throw new Error("no socket");
		await socket.take(({ type }) => type === "ready");

		const res = await send("DELETE", detail(link));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		await socket.take(({ type }) => type === "changed");

		const after = await dump();
		const { web_purged_segments: purged, ledger_tasks: tasks, ...rows } = after;
		const lines = before.web_room_messages?.filter((row) =>
			row.includes(START_OVER_TEXT),
		);
		// The line that started it goes; the one that ended it starts the next one.
		const started = lines?.find(
			(row) => !after.web_room_messages?.includes(row),
		);
		expect(lines).toHaveLength(2);
		for (const [table, left] of Object.entries(rows)) {
			const gone = before[table]?.filter(
				(row) =>
					table !== "web_threads" && (row.includes("bravo") || row === started),
			);
			if (
				![
					"agent_group_messages",
					"ledger_events",
					"web_pocket_links",
					"web_space_runs",
					"web_threads",
					"web_room_resets",
					"schedules",
				].includes(table)
			)
				expect([table, gone?.length]).not.toEqual([table, 0]);
			expect(left).toEqual(
				before[table]?.filter((row) => !gone?.includes(row)) ?? [],
			);
		}
		expect(tasks).toHaveLength(2);
		expect(purged).toHaveLength(1);
		expect(JSON.parse(purged?.[0] ?? "")).toMatchObject({
			segment: two.first.id,
			room,
			pending: null,
		});
		expect(
			JSON.stringify(after).replaceAll("thread of bravo", ""),
		).not.toContain("bravo");
		expect(files.has(two.file.id)).toBe(false);
		for (const { id } of [shared, one.file, three.file])
			expect(files.has(id)).toBe(true);
		expect(app.discarded).toMatchObject([
			{
				room,
				ended: {
					messages: [`app-${two.first.id}`, `app-${two.reply.id}`],
				},
			},
		]);

		const left = await list();
		expect(
			left.filter((entry) => entry.room === room).map((e) => e.segment),
		).toEqual([three.first.id, one.first.id]);
		expect(await find(three.first.id)).toMatchObject({ current: true });
		expect(await find(one.first.id)).toMatchObject({ current: false });
		expect(await read<object>(detail(await find(one.first.id)))).toMatchObject({
			messages: [{ id: one.first.id }, { id: one.reply.id }],
			more: false,
			newer: false,
		});
		expect(
			(await read<WorkSourcesView>("tasks/sources?query=bravo%20answer"))
				.entries,
		).toEqual([]);
		// The thread it started opens without an origin, never with a neighbour's.
		expect(await find(two.inThread)).not.toHaveProperty("parent");
		expect((await find(one.inThread)).parent?.segment).toBe(one.first.id);
		expect((await find(three.inThread)).parent?.segment).toBe(three.first.id);
		for (const { who, id } of drafts)
			expect(await read<object>(`tasks/${id}`, who)).toMatchObject({
				description: "my own words",
				work: {},
			});

		app.discarded.length = 0;
		await refused(() => send("DELETE", detail(link)), 404);
		const now = detail(await find(three.first.id));
		await refused(() => send("DELETE", now), 409);
		expect(
			(await send("DELETE", detail(await find(one.first.id)))).status,
		).toBe(200);
		expect((await find(three.first.id)).current).toBe(true);
	});

	test("a group's conversation takes the group's log and every seat with it", async () => {
		await app.team.createGroup({
			name: "pair",
			displayName: "Pair",
			members: ["guide", "scout"],
		});
		const room = groupRoomKey(app.surface, "pair");
		const say = (text: string) =>
			sql()`INSERT INTO agent_group_messages (guild_id, group_name, author, author_name, text)
			SELECT guild_id, ${`pair@${app.surface}`}, 'guide', 'Guide', ${text} FROM agent_groups WHERE name='pair'`;
		const ended = await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "delta",
		});
		await say("delta");
		await Bun.sleep(5);
		await restart(room);
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "echo",
		});
		await say("echo");
		expect((await send("DELETE", detail(await find(ended.id)))).status).toBe(
			200,
		);
		const said: { text: string }[] =
			await sql()`SELECT text FROM agent_group_messages`;
		expect([...said]).toMatchObject([{ text: "echo" }]);
		expect(app.discarded.map((one) => one.room).sort()).toEqual([
			`agentgroup:${app.surface}.group.pair.guide`,
			`agentgroup:${app.surface}.group.pair.old`,
			`agentgroup:${app.surface}.group.pair.scout`,
			room,
		]);
	});

	test("only this owner, from this page, may delete a conversation he can read", async () => {
		const room = agentRoomKey(app.surface, "scout");
		const { first } = await conversation(room, "foxtrot");
		await restart(room);
		const url = detail(await find(first.id));
		await refused(() => send("DELETE", url, undefined, { who: "admin" }), 403);
		await refused(
			() => send("DELETE", url, undefined, { origin: "https://evil.test" }),
			403,
		);
		await refused(() => send("DELETE", url, undefined, { origin: null }), 403);
		await refused(() => rest(app, url, { method: "DELETE" }), 404);
		await refused(() => send("DELETE", url.replace(/.$/, "0")), 404);
		await refused(() => send("DELETE", `${url}&segment=1`), 400);
		await refused(
			() => send("DELETE", url.replace(/generation=\w{4}/, "generation=0000")),
			404,
		);
		await refused(() => send("DELETE", "tasks/sources"), 400);
		app.controls.hide = room;
		await refused(() => send("DELETE", url), 404);
		app.controls.hide = undefined;
		let reads = 0;
		app.controls.verify = async () => (++reads > 1 ? "other" : "owner");
		await refused(() => send("DELETE", url), 404);
		app.controls.verify = undefined;
		// Owners share the rooms, and either may delete what both can read.
		expect(
			(await send("DELETE", url, undefined, { who: "other" })).status,
		).toBe(200);
	});

	test("nothing is deleted while something of the conversation waits", async () => {
		const room = agentRoomKey(app.surface, "scout");
		const { first } = await conversation(room, "golf");
		const stop = new AbortController();
		const surface = app.host.context.surfaces.of(room);
		const asked = surface
			?.prompts?.(room)
			?.confirm("Send it?", "golf", stop.signal);
		if (!asked) throw new Error("the app shows no cards");
		await Bun.sleep(5);
		const line = await app.log.reserveReset(room, "Guide", "restart");
		if (!line) throw new Error("no reset");
		const url = detail(await find(first.id));
		const waiting =
			"Something of this conversation is still running or waiting.";
		expect(await refused(() => send("DELETE", url), 409)).toStartWith(
			"The room has not finished starting over.",
		);
		await line.complete();
		expect(await refused(() => send("DELETE", url), 409)).toStartWith(waiting);
		stop.abort();
		await asked;
		await sql()`UPDATE approval_operations SET phase='open', expires_at=now() + interval '1 hour' WHERE source='golf'`;
		await refused(() => send("DELETE", url), 409);
		await sql()`UPDATE approval_operations SET phase='expired' WHERE source='golf'`;
		// All or nothing: the cards go after the messages.
		await sql()`CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`;
		await sql()`CREATE TRIGGER refuse_delete BEFORE DELETE ON web_room_cards EXECUTE FUNCTION refuse_delete()`;
		await refused(() => send("DELETE", url), 500);
		await sql()`DROP TRIGGER refuse_delete ON web_room_cards`;
		expect((await send("DELETE", url)).status).toBe(200);
		// What was still under way for the messages finds none, and writes none.
		const after = await dump();
		expect(await app.log.edit(room, first.id, "golf")).toBeUndefined();
		expect(
			await app.log.setDelivery(room, first.id, "cancelled"),
		).toBeUndefined();
		expect(await dump()).toEqual(after);
		await line.publish();
		expect(await app.log.startOver(room)).toBe(line.message.id);
	});

	test("files that a crash left are removed by the next sweep, by their recorded names", async () => {
		const room = agentRoomKey(app.surface, "scout");
		const { first, reply, file } = await conversation(room, "hotel");
		await restart(room);
		app.controls.broken = true;
		expect((await send("DELETE", detail(await find(first.id)))).status).toBe(
			200,
		);
		app.controls.broken = false;
		const left = () =>
			sql()`SELECT pending FROM web_purged_segments WHERE pending IS NOT NULL`;
		expect(await left()).toHaveLength(1);
		const sweep = new SegmentPurge(
			partial<PurgeHost>({
				host: partial<PurgeHost["host"]>({
					database: sql(),
					agents: app.host.context.services.get(AGENTS),
				}),
				files,
			}),
		);
		await sweep.finish();
		expect(await left()).toHaveLength(0);
		expect(files.has(file.id)).toBe(false);
		expect(app.discarded).toMatchObject([
			{ room, ended: { messages: [`app-${first.id}`, `app-${reply.id}`] } },
		]);
	});

	test("files that cannot be removed keep nobody else's", async () => {
		const room = agentRoomKey(app.surface, "scout");
		const held: RoomFile[] = [];
		app.controls.broken = true;
		for (const name of ["ferry", "tram"]) {
			const { first, file } = await conversation(room, name);
			await restart(room);
			held.push(file);
			const link = detail(await find(first.id));
			expect((await send("DELETE", link)).status).toBe(200);
		}
		app.controls.broken = false;
		const agents = app.host.context.services.get(AGENTS);
		const { endedRooms } = agents;
		if (!endedRooms) throw new Error("this host cannot delete");
		let first = true;
		const warnings: unknown[] = [];
		const sweep = (discard: typeof endedRooms.discard) =>
			new SegmentPurge(
				partial<PurgeHost>({
					host: partial<PurgeHost["host"]>({
						database: sql(),
						agents: { ...agents, endedRooms: { ...endedRooms, discard } },
						logger: partial<PurgeHost["host"]["logger"]>({
							warn: (one: unknown) => warnings.push(one),
						}),
					}),
					files,
				}),
			).finish();
		await sweep(async (where, stretch) => {
			if (first) {
				first = false;
				throw new Error("unreadable");
			}
			await endedRooms.discard(where, stretch);
		});
		expect(warnings).toHaveLength(1);
		expect(held.map(({ id }) => files.has(id))).toEqual([false, false]);
		const left = () =>
			sql()`SELECT 1 FROM web_purged_segments WHERE pending IS NOT NULL`;
		expect(await left()).toHaveLength(1);
		await sweep(endedRooms.discard);
		expect(await left()).toHaveLength(0);
	});

	test("an archived knight's last conversation can go, and the knight comes back without it", async () => {
		const room = agentRoomKey(app.surface, "old");
		const { first } = await conversation(room, "india");
		await app.team.archive(undefined, "old");
		await until(async () => app.directory.agent("old")?.status === "archived");
		const history = await read<{ entries: Link[] }>("archive/history");
		const entry = history.entries.find((one) => one.segment === first.id);
		if (!entry) throw new Error("not in the archive");
		await refused(
			() => send("DELETE", detail(entry), undefined, { who: "other" }),
			404,
		);
		expect((await send("DELETE", detail(entry))).status).toBe(200);
		expect(app.discarded).toMatchObject([{ room }]);
		app.discarded.length = 0;
		await refused(() => send("DELETE", detail(entry)), 404);
		await app.team.restore("old");
		expect((await list()).filter((one) => one.room === room)).toEqual([]);
		const next = await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "a new start",
		});
		expect(await find(next.id)).toMatchObject({ current: true });
		const thread = await app.threads.open(room, "later");
		const inside = await app.log.append({
			room: channelKey(app.surface, thread.id),
			kind: "agent",
			author: "Guide",
			text: "later work",
		});
		expect((await find(inside.id)).parent?.segment).toBe(next.id);
	});

	test("an archived task goes with its links; every refusal keeps it", async () => {
		expect((await read<TasksView>("tasks")).purge).toBe(true);
		const { book, owner } = app;
		const open = await book.change(
			await book.create({ title: "kilo", assignee: "guide" }),
			{ kind: "newSession" },
		);
		const conversationId = open.sessions[0]?.conversationId ?? "";
		const url = `tasks/${open.id}`;
		await refused(() => send("DELETE", url, { version: open.version }), 409);
		const hooks = book.webhooks?.({
			taskId: open.id,
			checkSession: async () => true,
			veto: () => false,
		});
		const hook = await hooks?.create({ name: "kilo" });
		if (!hook) throw new Error("no webhook");
		const deposit = await app.ledger.incoming?.(hook.webhook.id, hook.token);
		const task = await book.change(open, { kind: "archive" });
		const { version } = task;
		await refused(() => send("DELETE", url, { version: version - 1 }), 409);
		for (const body of [{}, { version: "1" }, { version, force: true }])
			await refused(() => send("DELETE", url, body), 400);
		await refused(
			() => send("DELETE", url, { version }, { who: "other" }),
			404,
		);
		await refused(
			() => send("DELETE", url, { version }, { who: "admin" }),
			403,
		);
		await refused(
			() => send("DELETE", url, { version }, { origin: "https://evil.test" }),
			403,
		);
		await refused(
			() =>
				rest(app, url, {
					method: "DELETE",
					body: JSON.stringify({ version }),
				}),
			404,
		);
		const [{ team }] =
			await sql()`SELECT team_id AS team FROM ledger_tasks WHERE id=${task.id}`;
		const [note, space, use] = [
			crypto.randomUUID(),
			crypto.randomUUID(),
			crypto.randomUUID(),
		];
		await sql()`INSERT INTO web_pocket_notes (team_id, owner_id, id, title) VALUES (${team}, ${owner}, ${note}, 'note')`;
		await sql()`INSERT INTO web_pocket_links (team_id, owner_id, request_id, note_id, task_id, task_version, from_task)
			VALUES (${team}, ${owner}, ${crypto.randomUUID()}, ${note}, ${task.id}, 1, true)`;
		await sql()`INSERT INTO web_spaces (team_id, owner_id, id, name, cloth, cur) VALUES (${team}, ${owner}, ${space}, 'space', 'pine', 1)`;
		await sql()`INSERT INTO web_space_runs (team_id, owner_id, space_id, el, task_id) VALUES (${team}, ${owner}, ${space}, 'button', ${task.id})`;
		await sql()`INSERT INTO web_vault_uses (team_id, owner_id, id, note_id, content_version, boot, agent, task_id, method, host, digest, state, expires_at)
			VALUES (${team}, ${owner}, ${use}, ${note}, 1, ${crypto.randomUUID()}, 'guide', ${task.id}, 'GET', 'example.test', 'x', 'waiting', now() + interval '1 minute')`;
		expect(
			await refused(() => send("DELETE", url, { version }), 409),
		).toStartWith("Something of this task is still running or waiting.");
		await sql()`UPDATE web_vault_uses SET state='declined' WHERE id=${use}`;
		const branch = await send("POST", "tasks", {
			title: "branch",
			description: "kept words",
			work: { source: { kind: "task", taskId: task.id, conversationId } },
		});
		expect(branch.status).toBe(200);
		const { id: child } = (await branch.json()) as { id: string };

		const res = await send("DELETE", url, { version });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(JSON.stringify(await dump())).not.toContain(task.id);
		expect(app.discarded).toEqual([{ room: `agenttask:${conversationId}` }]);
		app.discarded.length = 0;
		await refused(() => send("DELETE", url, { version }), 404);
		expect((await send("GET", url)).status).toBe(404);
		expect(await read<object>(`tasks/${child}`)).toMatchObject({
			description: "kept words",
			work: {},
		});
		expect(
			(await read<TasksView>("tasks")).tasks.map(({ id }) => id),
		).toContain(child);
		await read("tasks/status");
		expect(await deposit?.("late")).toBe(false);
	});
});
