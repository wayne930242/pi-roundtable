import { afterEach, expect, test } from "bun:test";
import type { ChannelKey, RouteSocket } from "pi-roundtable";
import { partial, silentLogger } from "pi-roundtable/testing";
import {
	APP_PROTOCOL,
	type ClientFrame,
	type RoomMessage,
	type ServerFrame,
} from "../api-types.ts";
import { Gate } from "../gate.ts";
import { HostApp, type HostAppOptions } from "../host/host-app.ts";
import type { Visitor } from "../visitors.ts";
import { WebAppRegistry } from "../web-app.ts";
import { BlockAnswering } from "./block-answering.ts";
import type { BlockAnswers } from "./block-answers.ts";
import { OwnerDesk } from "./desk.ts";
import { QueuedDelivery } from "./queued-delivery.ts";
import type { RoomLog } from "./room-log.ts";
import { RoomRestarts } from "./room-resets.ts";
import type { Rooms } from "./rooms.ts";
import { SocketRoute, type SocketRouteOptions } from "./socket.ts";
import { type AppSocket, Sockets } from "./sockets.ts";
import type { AppSurface } from "./surface.ts";
import type { Uploads } from "./uploads.ts";

const board: ChannelKey = "app:board.room1234";
const agent: ChannelKey = "app:agent.guide";
const send = (room: string): ClientFrame => ({
	type: "send",
	room,
	id: "one",
	text: "Hello",
});
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
const cleanup: (() => void)[] = [];
afterEach(async () => {
	for (const close of cleanup.splice(0).reverse()) close();
	await drain();
});

// Hold the next visit to a named boundary. Sibling frames run without waiting for it.
function fixture() {
	const holds = new Map<string, Promise<void>>();
	function hold(stage: string) {
		const wait = Promise.withResolvers<void>();
		holds.set(stage, wait.promise);
		cleanup.push(wait.resolve);
		return async () => {
			await drain();
			expect(holds.has(stage), `did not reach ${stage}`).toBe(false);
			return wait.resolve;
		};
	}
	function at(stage: string) {
		const wait = holds.get(stage);
		holds.delete(stage);
		return wait;
	}
	const logger = silentLogger();
	const registry = new WebAppRegistry("app");
	const sockets = new Sockets(logger);
	const effects: string[] = [];
	const reads: string[] = [];
	const login = { id: "ada", role: "reader", checks: 0 };
	function visitor(): Visitor {
		const { id, role } = login;
		return {
			principal: { id, displayName: id.toUpperCase(), disabled: false },
			tier: "owner",
			speakerId: `idp:${id}`,
			roles: [role],
		};
	}
	const authenticator = {
		authenticate: async () => ({
			visitor: visitor(),
			actor: { provider: "idp", subject: login.id, name: login.id },
		}),
		recheck: async () => {
			login.checks++;
			const result = visitor();
			await at("login");
			return { visitor: result };
		},
	};
	const desk = new OwnerDesk({
		logger,
		graceMs: 60_000,
		liveApprovals: { registry, gate: new Gate({ registry }), authenticator },
		broadcast: (frame, room) => sockets.deliver(frame, { room }),
		resume: () => {
			effects.push("resume");
		},
		namesOf: async () => [],
	});
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async (viewer) => {
			reads.push(`${viewer.principalId}:${viewer.roles.join()}`);
			await at("access");
			return { read: true, act: true, send: ["turn"] };
		},
		buttons: async () => {
			await at("buttons");
			return ["yes"];
		},
		act: async () => {
			effects.push("act");
			return { ok: true };
		},
		send: async () => {
			effects.push("kind");
			await at("kind");
			return "accepted";
		},
	});
	registry.registerPage({
		id: "inbox",
		label: "Inbox",
		place: "main",
		visible: async () => {
			await at("visible");
			return true;
		},
		view: async () => ({ title: "Inbox", sections: [] }),
		act: async () => {
			effects.push("page");
			return { ok: true };
		},
	});
	const rooms = partial<Rooms>({
		notesOn: async () => true,
		resolve: async () => {
			await at("resolve");
			return {
				key: agent,
				kind: "agent",
				name: "guide",
				displayName: "Guide",
				readOnly: false,
			};
		},
	});
	const uploads = partial<Uploads>({
		maxBytes: 1,
		claim: () => [],
		use: () => {},
		refOf: () => {
			throw new Error("no files");
		},
	});
	const row: RoomMessage = {
		id: 1,
		room: agent,
		kind: "owner",
		author: "ADA",
		principalId: "ada",
		text: "Hello",
		at: new Date(0).toISOString(),
		files: [],
	};
	const log = partial<RoomLog>({
		get: async () => {
			await at("stored");
			return row;
		},
		answerable: async () => {
			await at("reply");
			return {
				...row,
				kind: "agent",
				text: "```options\n- title: A\n- title: B\n```",
			};
		},
		answers: partial<BlockAnswers>({
			take: async () => {
				effects.push("take");
				await at("taken");
				return { created: true };
			},
			release: async () => {
				effects.push("release");
			},
			link: async () => {
				effects.push("link");
			},
		}),
	});
	const surface = partial<AppSurface>({
		started: true,
		orderFresh: new RoomRestarts(log, logger, () => {}).order,
		delivery: new QueuedDelivery({
			log,
			isHostRoom: () => false,
			show: () => {},
		}),
		activityOf: () => ({ typing: false, stoppable: false }),
		publish: async (message) => {
			effects.push(`publish:${message.principalId}:${message.author}`);
			await at("published");
			return row;
		},
		deliver: (message) => {
			effects.push(`turn:${message.authorId}:${message.actor?.subject}`);
		},
		showChange: () => {},
	});
	const conversations: SocketRouteOptions["conversations"] = {
		stop: () => {
			effects.push("stop");
			return true;
		},
		editQueued: () => {
			effects.push("edit");
			return "refused";
		},
		cancelQueued: () => {
			effects.push("cancel");
			return "refused";
		},
	};
	const host = new HostApp({
		surface: "app",
		registry,
		sockets,
		app: surface,
		desk,
		log,
		uploads,
		rooms,
		conversations,
		logger,
		cards: partial<HostAppOptions["cards"]>({
			get: async () => ({
				id: "one",
				room: board,
				title: "Test",
				body: "Test",
				buttons: [{ id: "yes", label: "Yes" }],
				createdAt: new Date(),
				updatedAt: new Date(),
			}),
		}),
		reads: partial<HostAppOptions["reads"]>({
			advance: async () => {
				effects.push("read");
				await at("mark");
				return undefined;
			},
		}),
		files: partial({}),
		nameOf: async (id) => id,
		roomUrl: (key) => key,
		maxFileBytes: 1,
	});
	host.install();
	sockets.setRoomReader((c, key) => host.access.readNow(c, key));
	cleanup.push(() => {
		sockets.each(
			() => true,
			(c) => sockets.remove(c),
		);
		desk.stop();
		host.stop();
	});
	const origin = "https://app.example.test";
	const route = new SocketRoute({
		origin,
		path: "/socket",
		registry,
		sockets,
		desk,
		surface,
		uploads,
		rooms,
		conversations,
		logger,
		authenticator,
		blockAnswers: new BlockAnswering({ rooms, log, surface, logger }),
		audienceOf: (room) => ({ room }),
		characterOf: async () => {
			await at("character");
			return undefined;
		},
		gate: {
			required: async () => {
				await at("gate");
				return [];
			},
			onChanged: () => () => {},
		},
	}).route();
	async function open() {
		const admission = await route.accept(
			new Request(`${origin}/socket`, {
				headers: { origin, "sec-websocket-protocol": APP_PROTOCOL },
			}),
		);
		if (admission instanceof Response) throw new Error("upgrade refused");
		const { data } = admission;
		const frames: ServerFrame[] = [];
		const closes: number[] = [];
		const socket: RouteSocket<AppSocket> = {
			data,
			send: (raw) => {
				frames.push(JSON.parse(String(raw)));
				return "sent";
			},
			// Leave the transport writable until the test completes the handshake.
			close: (code) => {
				closes.push(code ?? 1000);
			},
		};
		route.open?.(socket);
		await drain();
		const message = (frame: ClientFrame) =>
			route.message(socket, JSON.stringify(frame));
		const check = () => message({ type: "visibility", visible: true });
		return {
			data,
			frames,
			closes,
			message,
			check,
			close: () => route.close?.(socket, 4401, ""),
			relink: async () => {
				login.id = "bea";
				login.role = "editor";
				await check();
			},
		};
	}
	return { sockets, surface, login, hold, desk, reads, effects, open };
}

test("same principal refreshes the room; a relink retires all audiences before close and reconnect starts empty", async () => {
	const f = fixture();
	const a = await f.open();
	await a.message({ type: "subscribe", room: board });
	f.login.role = "author";
	await a.check();
	await drain();
	expect(f.reads).toEqual(["ada:reader", "ada:author"]);
	expect(a.closes).toEqual([]);
	const post = () =>
		f.sockets.deliver({ type: "room_changed", room: board }, { room: board });
	post();
	await drain();
	expect(a.frames.map((frame) => frame.type)).toEqual([
		"ready",
		"room_changed",
	]);
	const wait = Promise.withResolvers<void>();
	cleanup.push(wait.resolve);
	f.sockets.renderCard(board, async () => {
		await wait.promise;
		return undefined;
	});
	post();
	await drain();
	const joining = f.hold("access");
	const join = a.message({ type: "subscribe", room: "app:board.room2222" });
	const finish = await joining();
	await a.relink();
	const checks = f.login.checks;
	f.sockets.deliver({ type: "changed" }, { connection: a.data });
	f.sockets.deliver({ type: "changed" }, { principal: "ada" });
	f.sockets.deliver({ type: "changed" }, { owners: true });
	post();
	await a.message(send(agent));
	await a.message({ type: "subscribe", room: board });
	finish();
	wait.resolve();
	await join;
	await drain();
	expect(a.frames.map((frame) => frame.type)).toEqual([
		"ready",
		"room_changed",
	]);
	expect(a.closes).toEqual([4401]);
	expect(f.login.checks).toBe(checks);
	expect(f.sockets.size).toBe(0);
	expect(f.sockets.anyVisible()).toBe(false);
	expect(f.sockets.reaches(a.data, { owners: true })).toBe(false);
	expect(a.data.subscriptions.size).toBe(0);
	expect(a.data.recheck).toBeUndefined();
	expect(a.data.roomReader).toBeUndefined();
	expect(a.data).toMatchObject({
		principal: { id: "ada", name: "ADA" },
		speakerId: "idp:ada",
		roles: ["author"],
	});
	expect(f.effects).toEqual([]);
	const b = await f.open();
	await a.close();
	post();
	await drain();
	expect(b.frames).toMatchObject([
		{ type: "ready", principal: "bea", name: "BEA" },
	]);
	await b.message({ type: "subscribe", room: board });
	await b.message(send(agent));
	expect(f.reads.at(-1)).toBe("bea:editor");
	expect(f.effects).toEqual(["publish:bea:BEA", "turn:bea:bea"]);
	expect(f.sockets.size).toBe(1);
});

for (const stage of ["login", "gate"]) {
	test(`a successful ${stage} returning after the mismatch cannot commit a write or revive the socket`, async () => {
		const f = fixture();
		const a = await f.open();
		const held = f.hold(stage);
		const request = a.message(send(agent));
		const release = await held();
		await a.relink();
		f.login.id = "ada";
		release();
		await request;
		await a.message(send(agent));
		expect(f.effects).toEqual([]);
		expect(a.closes).toEqual([4401]);
		expect(f.login.checks).toBe(3);
	});
}

test("a mismatch from an older check ends even a newer grant without undoing a completed turn", async () => {
	const f = fixture();
	const a = await f.open();
	const held = f.hold("login");
	const mismatch = a.relink();
	const release = await held();
	f.login.id = "ada";
	await a.message(send(agent));
	release();
	await mismatch;
	await a.message(send(agent));
	expect(f.effects).toEqual(["publish:ada:ADA", "turn:ada:ada"]);
	expect(a.closes).toEqual([4401]);
});

test("a pending ready cannot start a relinked socket", async () => {
	const f = fixture();
	const held = f.hold("character");
	const a = await f.open();
	const release = await held();
	await a.relink();
	release();
	await drain();
	expect(a.frames).toEqual([]);
	expect(a.data.started).not.toBe(true);
	expect(a.closes).toEqual([4401]);
});

const block: ClientFrame = {
	type: "block_answer",
	id: "answer",
	room: agent,
	message: 1,
	block: 0,
	answer: { kind: "pick", fields: [["picked", "A"]] },
};
const cases: [ClientFrame, string, string[]?][] = [
	[send(board), "access"],
	[send(board), "kind", ["kind"]],
	[send(board), "published", ["kind", "publish:ada:ADA"]],
	[send(board), "mark", ["kind", "publish:ada:ADA", "read"]],
	[{ type: "stop", room: board }, "access"],
	[{ type: "read", room: board, upTo: 1 }, "access"],
	[
		{ type: "act", room: board, action: "yes", card: "one", id: "one" },
		"buttons",
	],
	[{ type: "act", page: "inbox", action: "yes", id: "one" }, "visible"],
	[{ type: "stop", room: agent }, "resolve"],
	[
		{ type: "send", mode: "note", room: agent, id: "note", text: "Hello" },
		"resolve",
	],
	[send(agent), "published", ["publish:ada:ADA"]],
	[{ type: "edit_queued", room: agent, message: 1, text: "Edit" }, "stored"],
	[{ type: "cancel_queued", room: agent, message: 1 }, "stored"],
	[block, "reply"],
	[block, "taken", ["take", "release"]],
];
for (const [frame, stage, before = []] of cases) {
	test(`${frame.type} in ${"room" in frame ? frame.room : "page"} cannot spend a grant after ${stage} crosses a relink`, async () => {
		const f = fixture();
		const a = await f.open();
		const held = f.hold(stage);
		const request = a.message(frame);
		const release = await held();
		// The host acknowledges publication before advancing the read mark.
		const emitted = [...a.frames];
		expect(emitted.map((frame) => frame.type)).toEqual(
			stage === "mark" ? ["ready", "accepted"] : ["ready"],
		);
		await a.relink();
		release();
		await request;
		expect(f.effects).toEqual(before);
		expect(a.frames).toEqual(emitted);
	});
}

test("a turn waiting behind a reset does not start publication after a relink", async () => {
	const f = fixture();
	const a = await f.open();
	const held = Promise.withResolvers<void>();
	cleanup.push(held.resolve);
	const reset = f.surface.orderFresh(agent, () => held.promise);
	const request = a.message(send(agent));
	await drain();
	expect(f.effects).toEqual([]);
	await a.relink();
	held.resolve();
	await Promise.all([reset, request]);
	expect(f.effects).toEqual([]);
});

for (const managed of [false, true]) {
	test(`a ${managed ? "managed" : "native"} approval cannot consume a card across a relink`, async () => {
		const f = fixture();
		const a = await f.open();
		const scope = {
			principalId: "ada",
			tier: "owner" as const,
			speakerId: "idp:ada",
			escalate: "owners" as const,
		};
		const origin = { source: "Guide", requester: "Ada", current: () => true };
		void f.desk
			.prompts(board, scope, managed ? origin : undefined)
			.confirm("Confirm", "Continue?", undefined, "owner");
		const frame = f.desk.openFrames()[0]?.frame;
		if (frame?.type !== "prompt") throw new Error("missing approval");
		const prompt = frame.prompt.id;
		const held = f.hold("access");
		const request = a.message({ type: "approval", prompt, approved: true });
		const release = await held();
		if (managed)
			f.login.id = "bea"; // The approval's own login discovers the relink.
		else await a.relink();
		release();
		await request;
		expect(f.desk.roomOf(prompt)).toBe(board);
		expect(a.closes).toEqual([4401]);
		expect(f.sockets.size).toBe(0);
	});
}
