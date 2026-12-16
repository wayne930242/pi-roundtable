import { afterAll, beforeAll, expect, test } from "bun:test";
import { AGENTS, agentRoomKey } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	WorkMessagesView,
	WorkResumeReceipt,
	WorkSourcesView,
} from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { until } from "../testing/app-fixture.ts";
import { Client, ofType, rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

type Host = Awaited<ReturnType<typeof bootHandoff>>;

async function prepare(app: Host, cookie?: string) {
	const { host, surface, owner, team } = app;
	const { services, conversations, queue } = host.context;
	const server = services.get(AGENTS);
	const read = server.workSources;
	const handle = conversations.handleGuarded;
	if (!read || !handle) throw new Error("no guarded delivery");
	const name = `writer-${surface.slice(-8)}`;
	const room = agentRoomKey(surface, name);
	await team.createAgent(app.speaker, {
		name,
		displayName: name,
		prompt: name,
	});
	await until(async () => app.directory.agent(name)?.character);
	await app.log.append({ room, kind: "agent", author: name, text: "seed" });
	const headers = {
		"x-task-principal": encodeURIComponent(owner),
		...(cookie && { cookie }),
	};
	const list = await rest(app, "tasks/sources", { headers });
	const { entries } = (await list.json()) as WorkSourcesView;
	const current = entries.find((entry) => entry.room === room && entry.current);
	if (!current) throw new Error("no current segment");
	const { generation, segment } = current;
	const path = `tasks/sources/${encodeURIComponent(room)}`;
	const page = `${path}?generation=${generation}&segment=${segment}`;
	const observed: string[] = [];
	host.context.observe({ surface }, (message) => {
		observed.push(message.text);
	});
	const sql = host.context.database();
	const send = (text: string, signal?: AbortSignal, part = segment) =>
		rest(app, `${path}/resume`, {
			method: "POST",
			headers,
			body: JSON.stringify({ generation, segment: part, text }),
			...(signal && { signal }),
		});
	const quiet = () => until(async () => queue.size(room) === 0 || undefined);
	async function rows(text: string) {
		const result =
			await sql`SELECT id,room,principal_id,text,delivery FROM web_room_messages
			WHERE kind='owner' AND starts_with(room,${`${surface}:`}) AND strpos(text,${text.trim()})>0`;
		return [...result];
	}
	async function messages(credentials = headers) {
		const response = await rest(app, page, { headers: credentials });
		expect(response.status).toBe(200);
		return ((await response.json()) as WorkMessagesView).messages;
	}

	// Pause outside the real transaction, or after the router has taken the turn but
	// before the HTTP handler learns the outcome. Neither barrier changes a verdict.
	const pause = async (text: string, phase: "committed" | "accepted") => {
		const here = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const controller = new AbortController();
		let signal: AbortSignal | undefined;
		app.controls.verify = async (request) => {
			if (request.url.endsWith("/resume")) signal = request.signal;
			return undefined;
		};
		if (phase === "committed") {
			server.workSources = async (input) => {
				const result = await read(input);
				if (input.record) {
					here.resolve();
					await release.promise;
				}
				return result;
			};
		} else {
			conversations.handleGuarded = async (message, guard) => {
				const accepted = await handle(message, guard);
				if (accepted) {
					here.resolve();
					await release.promise;
				}
				return accepted;
			};
		}
		const response = send(text, controller.signal);
		const resume = () => {
			server.workSources = read;
			conversations.handleGuarded = handle;
			delete app.controls.verify;
			release.resolve();
		};
		try {
			await Promise.race([
				here.promise,
				response.then((r) => {
					throw new Error(`early response before ${phase}: ${r.status}`);
				}),
			]);
			// An independent read must already see this exact owner row.
			const stored = await rows(text);
			expect(stored).toMatchObject([{ room, principal_id: owner }]);
			return {
				id: Number(stored[0].id),
				resume,
				response,
				async disconnect() {
					controller.abort();
					await expect(response).rejects.toMatchObject({ name: "AbortError" });
					await until(async () => signal?.aborted || undefined);
				},
			};
		} catch (error) {
			resume();
			throw error;
		}
	};
	return {
		name,
		room,
		page,
		headers,
		segment,
		generation,
		send,
		rows,
		messages,
		quiet,
		pause,
		observed,
	};
}

async function refused(response: Response, text: string) {
	expect(response.status).toBe(404);
	expect(response.headers.get("cache-control")).toContain("no-store");
	expect(await response.text()).not.toContain(
		JSON.stringify(text.trim()).slice(1, -1),
	);
}

describeDb("guarded work resume receipts", () => {
	let app: Host;
	let source: Awaited<ReturnType<typeof prepare>>;
	beforeAll(async () => {
		app = await bootHandoff();
		source = await prepare(app);
	}, 30_000);
	afterAll(async () => app?.stop());

	test("a refusal before saving creates no receipt or owner message", async () => {
		const text = "not the requested segment";
		await refused(await source.send(text, undefined, source.segment + 1), text);
		expect(await source.rows(text)).toHaveLength(0);
		expect(app.turns).toHaveLength(0);
	});

	for (const lost of ["rename", "claim", "disconnect", "exclusion"]) {
		test(`${lost} after commit keeps one cancelled draft in its own segment, never live`, async () => {
			const text = `  ${lost} private draft\n\n🪶 \t`;
			const tab = await Client.open(app, "owner");
			if (!tab) throw new Error("socket refused");
			const owns = app.team.owns;
			try {
				await tab.take(ofType("ready"));
				const held = await source.pause(text, "committed");
				try {
					if (lost === "rename")
						await app.team.update(source.name, { displayName: "New name" });
					if (lost === "claim")
						app.team.owns = (key) =>
							key === source.room ? undefined : owns.call(app.team, key);
					if (lost === "disconnect") await held.disconnect();
					if (lost === "exclusion") app.controls.hide = source.room;
				} finally {
					held.resume();
				}
				if (lost !== "disconnect") await refused(await held.response, text);
				await source.quiet();
				if (lost === "disconnect")
					await until(
						async () => (await source.rows(text))[0]?.delivery || undefined,
					);
				if (lost === "exclusion") {
					await refused(
						await rest(app, source.page, { headers: source.headers }),
						text,
					);
					delete app.controls.hide;
				}
				// A refused frame fences earlier sends on this same socket.
				tab.send({
					type: "send",
					id: "stale",
					room: source.room,
					text: "no",
					segment: 1,
				});
				await tab.take(ofType("refused"));
				expect(JSON.stringify(tab.frames)).not.toContain(
					`${lost} private draft`,
				);
				expect(app.turns.map((t) => t.text)).not.toContain(text.trim());
				expect(source.observed).not.toContain(text.trim());
				expect(await source.rows(text)).toMatchObject([
					{ room: source.room, text, delivery: "cancelled" },
				]);
				expect(
					(await source.messages()).find((m) => m.id === held.id),
				).toMatchObject({
					text,
					delivery: "cancelled",
					principalId: app.owner,
				});
			} finally {
				app.team.owns = owns;
				delete app.controls.hide;
				tab.close();
			}
		});
	}

	test("one acceptance publishes only the new message, never replays a cancelled draft", async () => {
		const { room, generation, segment } = source;
		const text = "explicit new message";
		const before = app.turns.length;
		const heard = source.observed.length;
		const tab = await Client.open(app, "owner");
		if (!tab) throw new Error("socket refused");
		try {
			await tab.take(ofType("ready"));
			const response = await source.send(` ${text} `);
			expect(response.status).toBe(200);
			const receipt = (await response.json()) as WorkResumeReceipt;
			expect(receipt).toMatchObject({ room, generation, segment });
			const { message } = receipt;
			expect(await tab.take(ofType("message"))).toMatchObject({
				room,
				message: { id: message, text },
			});
			await source.quiet();
			const saved = (await source.messages()).find((m) => m.id === message);
			expect(saved).toMatchObject({ text, room, principalId: app.owner });
			expect(saved?.delivery).toBeUndefined();
			expect(await source.rows(text)).toMatchObject([{ text, delivery: null }]);
			expect(app.turns.slice(before).map((t) => t.text)).toEqual([text]);
			expect(source.observed.slice(heard)).toEqual([text]);
		} finally {
			tab.close();
		}
	});

	test("a disconnect after acceptance cannot cancel the accepted row", async () => {
		const text = "accepted before disconnect";
		const held = await source.pause(text, "accepted");
		try {
			await held.disconnect();
		} finally {
			held.resume();
		}
		await source.quiet();
		expect(app.turns.filter((t) => t.text === text)).toHaveLength(1);
		expect(await source.rows(text)).toMatchObject([{ text, delivery: null }]);
	});

	test("an ambiguous transport failure is not a negative receipt", async () => {
		const { conversations } = app.host;
		const original = conversations.handleGuarded;
		if (!original) throw new Error("no guarded delivery");
		const text = "lost receipt";
		conversations.handleGuarded = async (input, guard) => {
			await original(input, guard);
			throw new Error("outcome unknown");
		};
		try {
			expect((await source.send(text)).status).toBe(500);
			await source.quiet();
			expect(app.turns.filter((t) => t.text === text)).toHaveLength(1);
			expect(await source.rows(text)).toMatchObject([{ text, delivery: null }]);
		} finally {
			conversations.handleGuarded = original;
		}
	});
});

describeDb("guarded work resume with a web login", () => {
	test("logout after commit hides the draft until the owner signs back in", async () => {
		const app = await bootLogin();
		try {
			const sessions = new WebSessions(app.host.context.database(), {
				days: 1,
			});
			const login = () => sessions.create(app.actor("owner"), app.owner);
			const { token } = await login();
			const source = await prepare(app, `__Secure-rt_session=${token}`);
			const text = "private draft before logout";
			const held = await source.pause(text, "committed");
			try {
				await sessions.end(token);
			} finally {
				held.resume();
			}
			await refused(await held.response, text);
			const denied = await rest(app, source.page, { headers: source.headers });
			expect(denied.status).toBe(401);
			expect(await denied.text()).not.toContain(text);
			const page = await source.messages({
				...source.headers,
				cookie: `__Secure-rt_session=${(await login()).token}`,
			});
			expect(page.find((m) => m.id === held.id)).toMatchObject({
				text,
				delivery: "cancelled",
			});
			expect(app.turns).toHaveLength(0);
			expect(source.observed).toHaveLength(0);
		} finally {
			await app.stop();
		}
	}, 30_000);
});
