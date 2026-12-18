import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { agentRoomKey, IDENTITY } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { WorkSourcesView } from "../api-types.ts";
import { PushService } from "../push/triggers.ts";
import { until } from "../testing/app-fixture.ts";
import { Client, ofType, rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";
import { AppSurface } from "./surface.ts";

type Host = Awaited<ReturnType<typeof bootHandoff>>;

async function scene(app: Host, suffix: string) {
	// No previous page send in this room can mask an unprompted reply.
	const name = `${suffix}-${app.surface.slice(-8)}`;
	const room = agentRoomKey(app.surface, name);
	await app.team.createAgent(app.speaker, {
		name,
		displayName: name,
		prompt: name,
	});
	await until(async () => app.directory.agent(name)?.character);
	const seed = await app.log.append({
		room,
		kind: "agent",
		author: name,
		text: "seed",
	});
	const headers = { "x-task-principal": encodeURIComponent(app.owner) };
	const list = await rest(app, "tasks/sources", { headers });
	const { entries } = (await list.json()) as WorkSourcesView;
	const current = entries.find((entry) => entry.room === room && entry.current);
	if (!current) throw new Error("no current segment");
	const { generation, segment } = current;
	const { conversations, queue } = app.host.context;
	const handle = conversations.handleGuarded;
	if (!handle) throw new Error("no guarded delivery");
	const sql = app.host.context.database();
	const rows = async () => [
		...(await sql`SELECT id::int, kind, text, delivery FROM web_room_messages
			WHERE room=${room} AND id>${seed.id} ORDER BY id`),
	];
	const text = `  draft for ${name}\n\t`;
	const send = (signal?: AbortSignal) =>
		rest(app, `tasks/sources/${encodeURIComponent(room)}/resume`, {
			method: "POST",
			headers,
			body: JSON.stringify({ generation, segment, text }),
			...(signal && { signal }),
		});
	const observed: string[] = [];
	const off = app.host.context.observe(
		{ surface: app.surface, channels: [room] },
		(m) => {
			observed.push(m.text);
		},
	);
	const push = spyOn(PushService.prototype, "reply");
	const resumed = spyOn(AppSurface.prototype, "resumed");
	const owns = app.team.owns;
	return {
		room,
		text,
		send,
		handle,
		conversations,
		rows,
		async settle(tabs: Client[]) {
			await until(async () => queue.size(room) === 0 || undefined);
			// Fence each socket without dispatching another message.
			for (const tab of tabs) {
				tab.send({ type: "send", room, segment, id: "fence", text: "no" });
				await tab.take((f) => f.type === "refused" && f.code === "bad_frame");
			}
			const frames = tabs.map((tab) =>
				tab.frames.flatMap((f) =>
					f.type === "message" && f.room === room
						? [[f.message.id, f.message.kind, f.message.text]]
						: [],
				),
			);
			return {
				frames,
				turns: app.turns.filter((t) => t.channel === room).map((t) => t.text),
				observed,
				publications: resumed.mock.calls.length,
				pushes: push.mock.calls.length,
			};
		},
		close() {
			conversations.handleGuarded = handle;
			app.team.owns = owns;
			delete app.controls.verify;
			resumed.mockRestore();
			push.mockRestore();
			off();
		},
	};
}

describeDb("work resume publication at the router's acceptance", () => {
	let app: Host;
	const tabs: Client[] = [];
	beforeAll(async () => {
		app = await bootHandoff();
		// This fixture provisions new principals on app, not its private work surface.
		const identity = app.host.context.services.get(IDENTITY);
		const admin = await identity.resolve(app.actor("admin"), {
			conversation: "app:session",
		});
		expect(admin?.tier).toBe("admin");
		for (const who of ["owner", "owner", "admin", "other"]) {
			app.controls.blocked = who === "other";
			const tab = await Client.open(app, who);
			if (!tab) throw new Error(`no ${who} socket`);
			tabs.push(tab);
			const ready = await tab.take(ofType("ready"));
			expect(!!ready.gate).toBe(app.controls.blocked);
		}
		delete app.controls.blocked;
	}, 30_000);
	afterAll(async () => {
		for (const tab of tabs) tab.close();
		await app?.stop();
	});

	async function delivered(s: Awaited<ReturnType<typeof scene>>) {
		const result = await s.settle(tabs);
		const saved = await s.rows();
		const text = s.text.trim();
		expect(saved).toMatchObject([
			{ kind: "owner", text, delivery: null },
			{ kind: "agent", text: "done", delivery: null },
		]);
		const sent = saved.map((m) => [m.id, m.kind, m.text]);
		expect(result).toEqual({
			frames: [sent, sent, [], []],
			turns: [text],
			observed: [text],
			publications: 1,
			pushes: 0,
		});
	}

	test("an accepted turn reaches eligible tabs in order even if the caller disconnects before the receipt", async () => {
		const s = await scene(app, "disconnect");
		const held = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const controller = new AbortController();
		let signal: AbortSignal | undefined;
		app.controls.verify = async (request) => {
			if (request.url.endsWith("/resume")) signal = request.signal;
			return undefined;
		};
		s.conversations.handleGuarded = async (message, guard) => {
			const accepted = await s.handle(message, guard);
			if (accepted) {
				held.resolve();
				await release.promise;
			}
			return accepted;
		};
		try {
			const pending = s.send(controller.signal);
			await Promise.race([
				held.promise,
				pending.then((r) => {
					throw new Error(`early ${r.status}`);
				}),
			]);
			controller.abort();
			await expect(pending).rejects.toMatchObject({ name: "AbortError" });
			await until(async () => signal?.aborted || undefined);
			// Even a fast reply completing before HTTP resumes must be classified as asked.
			await delivered(s);
			release.resolve();
			await delivered(s);
		} finally {
			release.resolve();
			s.close();
		}
	});

	test("a lost final claim after every web check leaves only the original cancelled draft", async () => {
		const s = await scene(app, "withdraw");
		const owns = app.team.owns;
		let withdrew = false;
		s.conversations.handleGuarded = (message, guard) =>
			s.handle(message, {
				...guard,
				async accept() {
					const id = await guard.accept();
					app.team.owns = (room) =>
						room === s.room ? undefined : owns.call(app.team, room);
					withdrew = true;
					return id;
				},
			});
		try {
			expect((await s.send()).status).toBe(404);
			expect(withdrew).toBe(true);
			expect(await s.settle(tabs)).toEqual({
				frames: [[], [], [], []],
				turns: [],
				observed: [],
				publications: 0,
				pushes: 0,
			});
			expect(await s.rows()).toMatchObject([
				{ kind: "owner", text: s.text, delivery: "cancelled" },
			]);
		} finally {
			s.close();
		}
	});

	for (const mode of ["legacy", "throw", "reject"]) {
		test(`one publication and one turn with a ${mode} notification path`, async () => {
			const s = await scene(app, mode);
			let calls = 0;
			s.conversations.handleGuarded = (message, guard) => {
				const { principalId, check, accept } = guard;
				if (mode === "legacy")
					return s.handle(message, { principalId, check, accept });
				return s.handle(message, {
					...guard,
					onAccepted() {
						calls++;
						guard.onAccepted?.();
						const error = new Error("notification failed after sending");
						if (mode === "throw") throw error;
						return Promise.reject(error);
					},
				});
			};
			try {
				const response = await s.send();
				expect(response.status).toBe(200);
				expect(await response.json()).toMatchObject({
					message: (await s.rows())[0].id,
				});
				expect(calls).toBe(mode === "legacy" ? 0 : 1);
				await delivered(s);
			} finally {
				s.close();
			}
		});
	}
});
