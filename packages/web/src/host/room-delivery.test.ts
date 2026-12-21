import { expect, test } from "bun:test";
import type { ChannelKey } from "pi-roundtable";
import { partial, silentLogger } from "pi-roundtable/testing";
import type { RoomMessage, ServerFrame } from "../api-types.ts";
import { OwnerDesk } from "../app/desk.ts";
import { type AppSocket, Sockets } from "../app/sockets.ts";
import { WebAppRegistry } from "../web-app.ts";
import { HostAccess } from "./access.ts";
import {
	type HostRoomsOptions,
	HostRoomsService,
	ListedKinds,
} from "./rooms-service.ts";

const room: ChannelKey = "app:board.room1234";
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

async function fixture() {
	const registry = new WebAppRegistry("app");
	const logger = silentLogger();
	const sockets = new Sockets(logger);
	const entered = Promise.withResolvers<void>();
	const buttons = Promise.withResolvers<void>();
	const grant = Promise.withResolvers<boolean>();
	const roles = ["read"];
	const reads: string[][] = [];
	const renders: string[][] = [];
	const shown: number[] = [];
	const controls = {
		read: () => grant.promise,
		render: () => {},
	};
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async (viewer) => {
			reads.push([...viewer.roles]);
			if (reads.length > 1 && !(await controls.read())) return;
			return { read: true, act: true, send: [] };
		},
		buttons: async (viewer) => {
			renders.push([...viewer.roles]);
			const allowed = viewer.roles.includes("observer") ? [] : ["open"];
			controls.render();
			entered.resolve();
			await buttons.promise;
			return allowed;
		},
	});
	const access = new HostAccess({ registry, sockets, logger });
	registry.setAccess(access);
	const frames: string[] = [];
	const connection: AppSocket = {
		principal: { id: "bea", name: "Bea" },
		started: true,
		speakerId: "token:bea",
		actor: undefined,
		expiresAt: undefined,
		tier: "owner",
		roles,
		gated: false,
		visible: true,
		focus: room,
		subscriptions: new Set([room]),
	};
	sockets.setRoomReader((c, key) => access.readNow(c, key));
	sockets.add(connection, {
		data: connection,
		send: (data) => {
			const frame: ServerFrame = JSON.parse(String(data));
			frames.push(frame.type);
			if (frame.type === "host_card")
				shown.push(frame.card.buttons?.length ?? 0);
			return "sent";
		},
		close: () => {},
	});
	const viewer = access.reader(connection);
	if (!viewer) throw new Error("missing socket reader");
	await access.of(viewer, room);
	const card = {
		id: "old",
		room,
		title: "Old",
		body: "",
		buttons: [{ id: "open", label: "Open" }],
		createdAt: new Date(),
		updatedAt: new Date(),
	};
	const message: RoomMessage = {
		id: 1,
		room,
		text: "same",
		files: [],
		at: new Date().toISOString(),
		author: "Bea",
		kind: "owner",
	};
	const rooms = new HostRoomsService(
		partial<HostRoomsOptions>({
			registry,
			sockets,
			access,
			listed: new ListedKinds(),
			now: Date.now,
			log: partial<HostRoomsOptions["log"]>({
				appendOnce: async () => ({ created: true, message }),
				edit: async () => message,
				remove: async () => message,
			}),
			cards: partial<HostRoomsOptions["cards"]>({
				create: async () => card,
			}),
		}),
	);
	registry.provide({ rooms });
	const desk = new OwnerDesk({
		broadcast: (frame, key) => sockets.deliver(frame, { room: key }),
		graceMs: 60_000,
		namesOf: async () => [],
		resume: () => {},
		logger,
	});
	const stop = new AbortController();
	const ask = () =>
		desk.prompts(room).confirm("Allow?", "Question", stop.signal, "owner");
	const finish = async (allowed: boolean) => {
		buttons.resolve();
		await drain();
		const before = [...frames];
		grant.resolve(allowed);
		await drain();
		expect(access.readNow(connection, room)).toBe(allowed);
		expect(connection.subscriptions.has(room)).toBe(allowed);
		return { before, after: [...frames] };
	};
	return {
		rooms: registry.rooms,
		roles,
		controls,
		reads,
		renders,
		shown,
		frames,
		grant,
		buttons,
		connection,
		granted: () => access.readNow(connection, room),
		post: () =>
			sockets.deliver({ type: "host_message", room, message }, { room }),
		card,
		ask,
		stop,
		entered: entered.promise,
		finish,
		close() {
			grant.resolve(false);
			buttons.resolve();
			desk.stop();
			sockets.remove(connection);
			access.stop();
		},
	};
}

test("a temporary in-place mismatch cannot revive the grant before the queue runs", async () => {
	const f = await fixture();
	try {
		expect(f.granted()).toBe(true);
		f.roles.push("observer");
		expect(f.granted()).toBe(false);
		f.post();
		f.roles.pop();
		expect(f.granted()).toBe(false);
		f.post();
		expect(await f.finish(true)).toEqual({
			before: [],
			after: ["host_message", "host_message"],
		});
		expect(f.reads).toEqual([["read"], ["read"]]);
	} finally {
		f.close();
	}
});

for (const allowed of [true, false]) {
	for (const [boundary, ...first] of [
		["queued post", "host_message"],
		["queued card", "host_card"],
		["buttons", "host_card"],
		["desk", "prompt", "prompt_closed"],
	] as const) {
		test(`in-place roles at ${boundary}: fresh grant ${allowed}`, async () => {
			const f = await fixture();
			try {
				const change = () => f.roles.push("observer");
				if (boundary === "queued post") {
					f.post();
					change();
				} else if (boundary === "desk") {
					change();
					void f.ask();
					f.stop.abort();
				} else {
					if (boundary === "buttons") {
						f.controls.render = () => {
							if (f.renders.length === 1) change();
						};
					}
					const stored = f.rooms.card(room, f.card);
					// After storage, before the first render microtask.
					if (boundary === "queued card") queueMicrotask(change);
					await stored;
					f.buttons.resolve();
				}
				await drain();
				expect(f.reads).toEqual([["read"], ["read", "observer"]]);
				f.post();
				const sent = await f.finish(allowed);
				expect(sent).toEqual({
					before: [],
					after: allowed ? [...first, "host_message"] : [],
				});
				if (boundary === "queued card" || boundary === "buttons") {
					expect(f.shown).toEqual(allowed ? [0] : []);
					expect(f.renders).toEqual([
						...(boundary === "buttons" ? [["read"]] : []),
						...(allowed ? [["read", "observer"]] : []),
					]);
				}
			} finally {
				f.close();
			}
		});
	}
}

for (const latest of [true, false]) {
	test(`in-place roles at enqueue replace a stalled read: fresh grant ${latest}`, async () => {
		const f = await fixture();
		const old = Promise.withResolvers<boolean>();
		try {
			f.controls.read = () => old.promise;
			f.rooms.accessChanged("bea");
			await drain();
			f.controls.read = () => f.grant.promise;
			f.roles.push("observer");
			await f.rooms.card(room, f.card);
			f.post();
			await drain();
			expect(f.reads).toEqual([["read"], ["read"], ["read", "observer"]]);
			const sent = await f.finish(latest);
			expect(sent).toEqual({
				before: [],
				after: latest ? ["host_card", "host_message"] : [],
			});
			old.resolve(!latest);
			await drain();
			expect(f.frames).toEqual(sent.after);
			expect(f.connection.subscriptions.has(room)).toBe(latest);
		} finally {
			old.resolve(false);
			f.close();
		}
	});
}

test("a renderer that keeps changing roles waits for an independent check instead of spinning", async () => {
	const f = await fixture();
	try {
		f.buttons.resolve();
		f.grant.resolve(true);
		f.controls.render = () => {
			// A finite tripwire also catches an unbounded microtask retry loop.
			if (f.renders.length <= 4) f.roles.push("observer");
		};
		await f.rooms.card(room, f.card);
		f.post();
		await drain();
		expect([f.renders.length, f.frames]).toEqual([2, []]);
		f.controls.render = () => {};
		f.rooms.accessChanged("bea");
		await drain();
		expect(f.renders).toHaveLength(3);
		expect(f.frames).toEqual(["host_card", "host_message"]);
		expect(f.shown).toEqual([0]);
	} finally {
		f.close();
	}
});

for (const [op, frame] of [
	["post", "host_message"],
	["edit", "host_edited"],
	["remove", "host_removed"],
	["card", "host_card"],
] as const) {
	test(`a change at the ${op} delivery boundary keeps the frame before room_changed`, async () => {
		const f = await fixture();
		try {
			if (op === "post")
				await f.rooms.post(room, {
					text: "same",
					author: { name: "Bea", kind: "member" },
				});
			if (op === "edit") await f.rooms.edit(room, 1, "same");
			if (op === "remove") await f.rooms.remove(room, 1);
			if (op === "card") {
				await f.rooms.card(room, f.card);
				await Promise.resolve();
			}
			f.rooms.changed(room);
			expect((await f.finish(true)).after).toEqual([frame, "room_changed"]);
		} finally {
			f.close();
		}
	});
}

for (const allowed of [true, false]) {
	for (const replace of ["principal", "global"] as const) {
		test(`blocked card and refresh follow the superseding ${replace} grant: ${allowed}`, async () => {
			const f = await fixture();
			try {
				await f.rooms.card(room, f.card);
				await f.entered;
				f.rooms.changed(room);
				f.rooms.accessChanged(replace === "principal" ? "bea" : undefined);
				expect(await f.finish(allowed)).toEqual({
					before: [],
					after: allowed ? ["host_card", "room_changed"] : [],
				});
			} finally {
				f.close();
			}
		});
	}
	for (const event of ["open", "close", "blocked", "both"]) {
		test(`ordinary desk ${event} crosses only a renewed room grant: ${allowed}`, async () => {
			const f = await fixture();
			try {
				if (event === "close") void f.ask();
				if (event === "blocked") {
					await f.rooms.card(room, f.card);
					await f.entered;
				}
				f.rooms.changed(room);
				if (event === "blocked") await drain();
				if (event !== "close") void f.ask();
				if (event === "close" || event === "both") f.stop.abort();
				const before = event === "close" ? ["prompt"] : [];
				const after = ["prompt"];
				if (event === "close" || event === "both") after.push("prompt_closed");
				if (event === "blocked") after.push("host_card");
				after.push("room_changed");
				expect(await f.finish(allowed)).toEqual({
					before,
					after: allowed ? after : before,
				});
			} finally {
				f.close();
			}
		});
	}
}
