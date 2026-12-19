import { afterEach, expect, test } from "bun:test";
import type { ChannelKey, Logger } from "pi-roundtable";
import { partial } from "pi-roundtable/testing";
import type { ServerFrame } from "../api-types.ts";
import { OwnerDesk } from "../app/desk.ts";
import { viewerOfSocket } from "../app/socket-options.ts";
import { type AppSocket, Sockets } from "../app/sockets.ts";
import {
	type HostCard,
	type StoredHostCard,
	WebAppRegistry,
} from "../web-app.ts";
import { HostApp, type HostAppOptions } from "./host-app.ts";

const room: ChannelKey = "app:board.room1234";
const other: ChannelKey = "app:board.room5678";
const drain = () => new Promise<void>((done) => setImmediate(done));
const pair = ["card:first", "post:next"];
const author = { kind: "member", name: "Ada" } as const;
const card = (body: string): HostCard => ({
	title: "Choose",
	body,
	buttons: [{ id: "ok", label: "OK" }],
});

// Include every send. Revocation has the same wire type as a room broadcast,
// but must reach the socket only after the room is no longer followed.
function label(frame: ServerFrame, connection: AppSocket): string {
	switch (frame.type) {
		case "host_card":
			return `card:${frame.card.body}`;
		case "host_message":
			return `post:${frame.message.text}`;
		case "room_changed":
			return connection.subscriptions.has(frame.room) ? "changed" : "revoked";
		case "prompt":
			return `open:${frame.prompt.id}`;
		case "prompt_closed":
			return `close:${frame.prompt}`;
		default:
			return frame.type;
	}
}

const cleanups: (() => void)[] = [];
afterEach(async () => {
	for (const close of cleanups.splice(0)) close();
	await drain();
});

function fixture() {
	const registry = new WebAppRegistry("app");
	const warnings: unknown[] = [];
	const logger = partial<Logger>({ warn: (fields) => warnings.push(fields) });
	const sockets = new Sockets(logger);
	const reads: string[] = [];
	const renders: string[] = [];
	const gates = new Map<string, Promise<boolean>[]>();
	const controls = {
		typing: false,
		buttons: async (_speaker: string, _body: string) => {},
	};
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async ({ principalId }, id) => {
			reads.push(`${principalId}:${id}`);
			const gate = gates.get(principalId)?.shift();
			if (gate && !(await gate)) return;
			return { read: true, act: true, send: [] };
		},
		buttons: async ({ speakerId }, _id, stored) => {
			renders.push(`${speakerId}:${stored.body}`);
			await controls.buttons(speakerId, stored.body);
			return ["ok"];
		},
	});
	const desk = new OwnerDesk({
		broadcast: (frame, key) => sockets.deliver(frame, { room: key }),
		graceMs: 60_000,
		namesOf: async () => [],
		resume: () => {},
		logger,
	});
	const cards = new Map<string, StoredHostCard>();
	function store(key: string, id: string, value: HostCard): StoredHostCard {
		const stored = {
			...value,
			room: key as ChannelKey,
			id,
			createdAt: new Date(1),
			updatedAt: new Date(1),
		};
		cards.set(id, stored);
		return stored;
	}
	const host = new HostApp({
		surface: "app",
		registry,
		sockets,
		desk,
		app: partial<HostAppOptions["app"]>({
			activityOf: () => ({ typing: controls.typing, stoppable: false }),
		}),
		now: () => 1,
		logger,
		cards: partial<HostAppOptions["cards"]>({
			create: async (key, value) => store(key, String(cards.size), value),
			update: async (key, id, value) => store(key, id, value),
			get: async (_key, id) => cards.get(id),
		}),
		log: partial<HostAppOptions["log"]>({
			appendOnce: async ({ room, text, kind, author }) => ({
				created: true,
				message: {
					id: 1,
					room,
					text,
					kind,
					author,
					files: [],
					at: new Date(1).toISOString(),
				},
			}),
		}),
		reads: partial({}),
		files: partial({}),
		uploads: partial({}),
		rooms: partial({}),
		conversations: partial({}),
		nameOf: async (id) => id,
		roomUrl: (key) => key,
		maxFileBytes: 1024,
	});
	host.install();
	sockets.setRoomReader((c, key) => host.access.readNow(c, key));
	let stop = new AbortController();
	cleanups.push(() => {
		sockets.each(
			() => true,
			(c) => sockets.remove(c),
		);
		stop.abort();
		desk.stop();
		host.stop();
	});
	function open(id: string, speakerId = id) {
		const frames: string[] = [];
		const connection: AppSocket = {
			principal: { id, name: id },
			speakerId,
			tier: "owner",
			roles: [],
			actor: undefined,
			expiresAt: undefined,
			started: true,
			gated: false,
			visible: true,
			focus: room,
			subscriptions: new Set(),
		};
		sockets.add(connection, {
			data: connection,
			send: (data) => {
				frames.push(label(JSON.parse(String(data)), connection));
				return "sent";
			},
			close: () => {},
		});
		function membership(type: "subscribe" | "unsubscribe", key = room) {
			const handler = registry.frameHandler(type);
			if (!handler) throw new Error(type);
			return handler({
				frame: { type, room: key },
				connection,
				viewer: viewerOfSocket(connection),
				refuse: (code) => {
					throw new Error(code);
				},
			});
		}
		return {
			frames,
			connection,
			join: (key = room) => membership("subscribe", key),
			leave: () => membership("unsubscribe"),
			close: () => sockets.remove(connection),
			ready: () => host.access.readNow(connection, room),
		};
	}
	function gate(id: string) {
		const pause = Promise.withResolvers<boolean>();
		cleanups.push(() => pause.resolve(false));
		gates.set(id, [...(gates.get(id) ?? []), pause.promise]);
		return async (allow: boolean) => {
			expect(gates.get(id)).not.toContain(pause.promise);
			pause.resolve(allow);
			await drain();
		};
	}
	function block(speaker: string) {
		const pause = Promise.withResolvers<void>();
		cleanups.push(pause.resolve);
		controls.buttons = async (id, body) => {
			if (id === speaker && body === "first") await pause.promise;
		};
		return async () => {
			pause.resolve();
			await drain();
		};
	}
	return {
		open,
		gate,
		block,
		controls,
		sockets,
		reads,
		renders,
		warnings,
		rooms: registry.rooms,
		stop: () => host.stop(),
		ask: () => {
			if (stop.signal.aborted) stop = new AbortController();
			void desk.prompts(room).confirm("OK?", "Question", stop.signal, "owner");
			const frame = desk.openFrames()[0]?.frame;
			if (frame?.type !== "prompt") throw new Error("missing prompt");
			return frame.prompt.id;
		},
		abort: () => stop.abort(),
		post: (text = "next", key = room) =>
			registry.rooms.post(key, { author, text }),
		card: (body = "first") => registry.rooms.card(room, card(body)),
	};
}

for (const order of ["ab", "ba"]) {
	for (const reverse of [false, true]) {
		for (const allow of [true, false]) {
			for (const mode of ["single", "both-a", "both-b"]) {
				test(`open ${order}, reverse join ${reverse}, ${mode}, grant b ${allow}: a reader waits only for their own grant`, async () => {
					const f = fixture();
					const { a, b } =
						order === "ab"
							? { a: f.open("a"), b: f.open("b") }
							: { b: f.open("b"), a: f.open("a") };
					for (const c of (order === "ab") !== reverse ? [a, b] : [b, a])
						await c.join();
					const grantA = mode === "single" ? undefined : f.gate("a");
					const grantB = f.gate("b");
					f.rooms.accessChanged(grantA ? undefined : "b");
					expect([a.ready(), b.ready()]).toEqual([!grantA, false]);
					await f.card();
					await f.post();
					await drain();
					if (grantA) expect([a.frames, b.frames]).toEqual([[], []]);
					const expectedB = allow ? pair : ["revoked"];
					if (mode === "both-b") {
						await grantB(allow);
						expect([a.frames, b.frames]).toEqual([[], expectedB]);
						await grantA?.(true);
					} else {
						await grantA?.(true);
						expect([a.frames, b.frames]).toEqual([pair, []]);
						await grantB(allow);
					}
					expect([a.frames, b.frames]).toEqual([pair, expectedB]);
					expect(b.connection.subscriptions.has(room)).toBe(allow);
					expect([a.ready(), b.ready()]).toEqual([true, allow]);
					await f.post("later");
					await drain();
					expect(a.frames).toEqual([...pair, "post:later"]);
					expect(b.frames).toEqual(
						allow ? [...pair, "post:later"] : ["revoked"],
					);
				});
			}
		}
	}
}

for (const newestFirst of [true, false]) {
	for (const allow of [true, false]) {
		test(`changed during buttons, latest grant ${allow}, newest first ${newestFirst}`, async () => {
			const f = fixture();
			const b = f.open("b");
			const a = f.open("a");
			await a.join();
			await b.join();
			const finish = f.block("b");
			await f.card();
			await drain();
			expect(f.renders).toContain("b:first");
			const old = f.gate("b");
			f.rooms.changed(room);
			expect([a.ready(), b.ready()]).toEqual([false, false]);
			await drain();
			const prompt = f.ask();
			const latest = f.gate("b");
			f.rooms.accessChanged("b");
			f.abort();
			await f.post();
			await drain();
			const desk = [`open:${prompt}`, `close:${prompt}`];
			const host = ["card:first", "changed", "post:next"];
			function checkStreams(frames: string[]) {
				const actual = { desk: [] as string[], host: [] as string[] };
				for (const frame of frames) {
					const stream = desk.includes(frame) ? actual.desk : actual.host;
					stream.push(frame);
				}
				expect(actual).toEqual({ desk, host });
			}
			checkStreams(a.frames);
			await finish();
			if (!newestFirst) await old(!allow);
			expect(b.ready()).toBe(false);
			expect(b.frames).toEqual([]);
			await latest(allow);
			if (newestFirst) await old(!allow);
			expect(b.ready()).toBe(allow);
			expect(b.connection.subscriptions.has(room)).toBe(allow);
			if (allow) checkStreams(b.frames);
			else expect(b.frames).toEqual(["revoked"]);
		});
	}
}

test("a second socket of one principal and a second room do not wait on buttons", async () => {
	const f = fixture();
	const phone = f.open("a", "phone");
	const desk = f.open("a", "desk");
	await phone.join();
	await desk.join();
	await phone.join(other);
	const finish = f.block("phone");
	await f.card();
	await f.post();
	await f.post("elsewhere", other);
	await drain();
	expect(f.reads).toEqual(["a:room1234", "a:room5678"]);
	expect(phone.frames).toEqual(["post:elsewhere"]);
	expect(desk.frames).toEqual(pair);
	await finish();
	expect(phone.frames).toEqual(["post:elsewhere", ...pair]);
	expect(desk.frames).toEqual(pair);
});

test("a change announced by the first viewer's button renderer follows the card for every reader", async () => {
	const f = fixture();
	const a = f.open("a");
	const b = f.open("b");
	await a.join();
	await b.join();
	f.controls.buttons = async (speaker) => {
		if (speaker === "a") f.rooms.changed(room);
	};
	await f.card();
	await drain();
	expect(a.frames).toEqual(["card:first", "changed"]);
	expect(b.frames).toEqual(["card:first", "changed"]);
});

test("a failed render does not lose another reader's card or poison later work", async () => {
	const f = fixture();
	const b = f.open("b");
	const a = f.open("a");
	await b.join();
	await a.join();
	f.controls.buttons = async (speaker, body) => {
		if (speaker === "b" && body === "first") throw new Error("cannot paint");
	};
	await f.card();
	await f.post();
	await f.card("fresh");
	await drain();
	expect(f.warnings).toHaveLength(1);
	expect(b.frames).toEqual(["post:next", "card:fresh"]);
	expect(a.frames).toEqual([...pair, "card:fresh"]);
});

test("each card publication keeps its own stored version behind an earlier render", async () => {
	const f = fixture();
	const b = f.open("b");
	await b.join();
	const finish = f.block("b");
	await f.card();
	await drain();
	const { id } = await f.card("second");
	await f.post();
	await f.rooms.updateCard(room, id, card("updated"));
	await drain();
	expect(b.frames).toEqual([]);
	await finish();
	expect(b.frames).toEqual([
		"card:first",
		"card:second",
		"post:next",
		"card:updated",
	]);
});

test("finishing buttons after an immediate rejoin does not send the old card", async () => {
	const f = fixture();
	const b = f.open("b");
	await b.join();
	const finish = f.block("b");
	await f.card();
	await drain();
	expect(f.renders).toEqual(["b:first"]);
	await b.leave();
	await b.join();
	await finish();
	expect(b.ready()).toBe(true);
	expect(b.frames).toEqual([]);
});

for (const leave of ["rejoin", "disconnect", "stop", "denied"]) {
	test(`${leave} discards an unfinished render and its queued tail`, async () => {
		const f = fixture();
		const b = f.open("b");
		await b.join();
		const finish = f.block("b");
		await f.card();
		await drain();
		expect(f.renders).toEqual(["b:first"]);
		await f.post();
		await f.card("old");
		const expected: string[] = [];
		if (leave === "rejoin") await b.leave();
		if (leave === "disconnect") b.close();
		if (leave === "stop") f.stop();
		if (leave === "denied") {
			const deny = f.gate("b");
			f.rooms.changed(room);
			await drain();
			await deny(false);
			expect(b.connection.focus).toBeUndefined();
			expected.push("revoked");
			f.rooms.accessChanged("b");
		}
		if (leave === "denied" || leave === "rejoin") {
			f.controls.typing = true;
			const prompt = f.ask();
			await b.join();
			expected.push(`open:${prompt}`, "activity");
			f.abort();
			expected.push(`close:${prompt}`);
			await f.card("fresh");
			await f.post("later");
			await drain();
			expected.push("card:fresh", "post:later");
			expect(b.frames).toEqual(expected);
		}
		await finish();
		expect(b.frames).toEqual(expected);
		expect(f.renders).not.toContain("b:old");
	});
}

test("room-audience messages from the app also follow the earlier host card", async () => {
	const f = fixture();
	const b = f.open("b");
	await b.join();
	const finish = f.block("b");
	await f.card();
	await drain();
	f.sockets.deliver(
		{
			type: "host_message",
			room,
			message: {
				id: 1,
				room,
				text: "next",
				kind: "owner",
				author: "B",
				files: [],
				at: new Date(1).toISOString(),
			},
		},
		{ room },
	);
	expect(b.frames).toEqual([]);
	await finish();
	expect(b.frames).toEqual(pair);
});

test("the gate still applies after rendering and while draining the tail", async () => {
	const f = fixture();
	const b = f.open("b");
	await b.join();
	const finish = f.block("b");
	await f.card();
	await f.post();
	await drain();
	b.connection.gated = true;
	await finish();
	expect(b.frames).toEqual([]);
	b.connection.gated = false;
	await f.post("fresh");
	await drain();
	expect(b.frames).toEqual(["post:fresh"]);
});

for (const cancel of ["leave", "disconnect"]) {
	test(`a pending subscribe reply cannot undo ${cancel}`, async () => {
		const f = fixture();
		const b = f.open("b");
		const grant = f.gate("b");
		const joining = b.join();
		await drain();
		if (cancel === "leave") await b.leave();
		else b.close();
		f.ask();
		await grant(true);
		await joining;
		expect(b.connection.subscriptions.has(room)).toBe(false);
		expect(b.frames).toEqual([]);
	});
}

test("a late grant cannot resurrect the old subscription's queue or a cancelled prompt", async () => {
	const f = fixture();
	const b = f.open("b");
	await b.join();
	const grant = f.gate("b");
	f.rooms.accessChanged("b");
	await f.card();
	await f.post();
	f.ask();
	f.abort();
	await drain();
	await b.leave();
	const prompt = f.ask();
	const joining = b.join();
	await grant(true);
	await joining;
	await f.post("new");
	await drain();
	expect(b.frames).toEqual([`open:${prompt}`, "post:new"]);
	expect(f.renders).toEqual([]);
});
