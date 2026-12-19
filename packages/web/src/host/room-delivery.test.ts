import { expect, test } from "bun:test";
import type { ChannelKey } from "pi-roundtable";
import { partial, silentLogger } from "pi-roundtable/testing";
import type { RoomMessage } from "../api-types.ts";
import { OwnerDesk } from "../app/desk.ts";
import { viewerOfSocket } from "../app/socket-options.ts";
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
	let reads = 0;
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async () => {
			if (++reads > 1 && !(await grant.promise)) return;
			return { read: true, act: true, send: [] };
		},
		buttons: async () => {
			entered.resolve();
			await buttons.promise;
			return ["open"];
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
		roles: ["read"],
		gated: false,
		visible: true,
		focus: room,
		subscriptions: new Set([room]),
	};
	sockets.setRoomReader((c, key) => access.readNow(c, key));
	sockets.add(connection, {
		data: connection,
		send: (data) => {
			frames.push(JSON.parse(String(data)).type);
			return "sent";
		},
		close: () => {},
	});
	await access.of(viewerOfSocket(connection), room);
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
			logger,
			log: partial<HostRoomsOptions["log"]>({
				appendOnce: async () => ({ created: true, message }),
				edit: async () => message,
				remove: async () => message,
			}),
			cards: partial<HostRoomsOptions["cards"]>({
				create: async () => card,
				get: async () => card,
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
