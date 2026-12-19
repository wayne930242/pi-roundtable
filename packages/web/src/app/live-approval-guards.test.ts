import { afterEach, expect, jest, test } from "bun:test";
import type { ApprovalOptions, ChannelKey } from "pi-roundtable";
import { partial, silentLogger } from "pi-roundtable/testing";
import { Gate } from "../gate.ts";
import { HostAccess } from "../host/access.ts";
import {
	type HostRoomsOptions,
	HostRoomsService,
	ListedKinds,
} from "../host/rooms-service.ts";
import { viewerOf, WebAppRegistry } from "../web-app.ts";
import { OwnerDesk } from "./desk.ts";
import type { LiveAdmission } from "./live-approvals.ts";
import { answerCard } from "./socket-cards.ts";
import { type AppSocket, Sockets } from "./sockets.ts";

const ROOM = "app:board.private1" as ChannelKey;
const desks: OwnerDesk[] = [];
afterEach(() => {
	for (const desk of desks.splice(0)) desk.stop();
});

async function fixture(admitNow?: ApprovalOptions["admitNow"]) {
	const registry = new WebAppRegistry("app");
	const viewer = {
		principal: { id: "ada", displayName: "Ada", disabled: false },
		speakerId: "token:ada",
		tier: "owner" as const,
		roles: ["read"],
	};
	const who = {
		...viewerOf(viewer),
		actor: { provider: "token", subject: "ada", name: "Ada" },
	};
	const admission: LiveAdmission = { who, veto: () => false };
	const state = {
		allowed: true,
		current: true,
		failClose: false,
		closes: 0,
		rechecks: 0,
		beforeAuth: async () => {},
		beforeRead: async () => {},
		beforeButtons: async () => {},
	};
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async (actual) => {
			const allowed =
				(actual.principalId === "bea" || state.allowed) &&
				actual.roles.includes("read");
			await state.beforeRead();
			return allowed ? { read: true, act: true, send: [] } : undefined;
		},
		buttons: async () => {
			await state.beforeButtons();
			return ["open"];
		},
	});
	const sockets = new Sockets(silentLogger());
	const access = new HostAccess({
		registry,
		sockets,
		logger: silentLogger(),
	});
	registry.setAccess(access);
	const calls: string[] = [];
	const gate = new Gate({ registry });
	const desk = new OwnerDesk({
		liveApprovals: {
			registry,
			gate,
			authenticator: {
				recheck: async () => {
					state.rechecks++;
					await state.beforeAuth();
					// As in consoleVisitors, the sign-in can share its array with each recheck.
					return { visitor: { ...viewer } };
				},
			},
		},
		broadcast: (frame) => {
			if (frame.type === "prompt_closed" && state.failClose)
				throw new Error("socket closed");
		},
		closed: () => {
			state.closes++;
		},
		graceMs: 60_000,
		resume: () => {
			calls.push("unexpected report");
		},
		namesOf: async (ids) => [...ids],
		logger: silentLogger(),
	});
	desks.push(desk);
	const result = desk
		.prompts(
			ROOM,
			{ ...who, escalate: "owners" },
			{ source: "Guide", requester: "Ada", current: () => state.current },
		)
		.confirm(
			"Send?",
			"Send a note",
			undefined,
			"owner",
			{ late: () => "report" },
			undefined,
			{
				...(admitNow && { admitNow }),
				approvedBy: (by) => calls.push(by.speakerId),
				approvedPrompt: (id) => calls.push(id),
			},
		);
	const source = desk.liveApprovals;
	if (!source) throw new Error("no source");
	const [card] = await source.list(admission);
	if (!card) throw new Error("no initial card");
	const command = {
		ref: card.ref,
		generation: card.generation,
		revision: 1,
		requestId: crypto.randomUUID(),
		choice: "approve" as const,
	};
	const read = () => source.read(admission, card.ref);
	const list = () => source.list(admission);
	const claim = () => source.decide(admission, command);
	const native = () =>
		answerCard(
			{ desk, registry },
			who,
			{ type: "approval", prompt: card.ref, approved: true },
			admission,
		);
	state.rechecks = 0;
	return {
		access,
		admission,
		gate,
		source,
		sockets,
		registry,
		viewer,
		who,
		calls,
		state,
		command,
		result,
		list,
		read,
		claim,
		native,
	};
}

async function pausedPress(pass: number) {
	const entered = Promise.withResolvers<"checking">();
	const release = Promise.withResolvers<boolean>();
	let checks = 0;
	const f = await fixture(async () => {
		if (++checks !== pass) return true;
		entered.resolve("checking");
		return release.promise;
	});
	return { ...f, entered: entered.promise, release, checks: () => checks };
}

for (const loss of ["room", "login"]) {
	test(`the second access pass still sees ${loss} loss during initial admission`, async () => {
		const f = await pausedPress(1);
		const pending = f.claim();
		try {
			expect(await Promise.race([f.entered, pending])).toBe("checking");
			if (loss === "room") f.state.allowed = false;
			else f.viewer.principal.disabled = true;
		} finally {
			f.release.resolve(true);
		}
		expect(await pending).toBeUndefined();
		expect(f.calls).toEqual([]);
		expect(f.state.closes).toBe(0);
	});
}

for (const loss of [
	"room",
	"gate",
	"login",
	"role",
	"source",
	"denial",
	"error",
]) {
	test(`a ${loss} veto during the final admission leaves the card unanswered`, async () => {
		const f = await pausedPress(2);
		let signedOut = false;
		f.admission.session = "session";
		f.admission.watchSession = () => ({
			veto: () => signedOut,
			close: () => {},
		});
		const pending = f.claim();
		try {
			expect(await Promise.race([f.entered, pending])).toBe("checking");
			if (loss === "room") await f.access.forget({ room: ROOM });
			if (loss === "gate") f.gate.changed(f.who.principalId);
			if (loss === "login") signedOut = true;
			if (loss === "role") f.viewer.roles.length = 0;
			if (loss === "source") f.state.current = false;
			if (loss === "error") f.release.reject(new Error("lookup failed"));
		} finally {
			f.release.resolve(loss !== "denial");
		}
		expect(await pending).toBeUndefined();
		expect(f.calls).toEqual([]);
		expect(f.state.closes).toBe(0);
		signedOut = false;
		f.viewer.roles = ["read"];
		f.state.current = true;
		expect(await f.read()).toMatchObject({
			revision: 1,
			generation: f.command.generation,
		});
	});
}

test("an invalid decision cannot ask for admission; a native winner cannot be claimed twice", async () => {
	const f = await pausedPress(2);
	for (const change of [
		{ generation: "old" },
		{ revision: 2 },
		{ requestId: "bad" },
	]) {
		expect(
			await f.source.decide(f.admission, { ...f.command, ...change }),
		).toBeUndefined();
	}
	expect(f.checks()).toBe(0);
	const pending = f.claim();
	try {
		expect(await Promise.race([f.entered, pending])).toBe("checking");
		expect(await f.native()).toBeUndefined();
	} finally {
		f.release.resolve(true);
	}
	const receipt = await pending;
	expect(receipt).toMatchObject({ outcome: "approved" });
	expect(receipt?.requestId).toBeUndefined();
	expect(await f.claim()).toEqual(receipt);
	expect(await f.result).toBe("approved");
	expect(f.calls).toEqual([f.who.speakerId, f.command.ref]);
	expect(f.state.closes).toBe(1);
});

test("a card can expire during final admission before its timer fires", async () => {
	jest.useFakeTimers();
	try {
		const f = await pausedPress(2);
		const pending = f.claim();
		try {
			expect(await Promise.race([f.entered, pending])).toBe("checking");
			jest.setSystemTime(Date.now() + 24 * 3_600_000);
		} finally {
			f.release.resolve(true);
		}
		expect(await pending).toMatchObject({ outcome: "expired" });
		expect(await f.result).toBe("expired");
		expect(f.calls).toEqual([]);
		expect(f.state.closes).toBe(1);
	} finally {
		jest.useRealTimers();
	}
});

for (const revoke of ["room", "role"]) {
	test(`managed decisions never spend a warmed native read after ${revoke} revocation`, async () => {
		const f = await fixture();
		expect(await f.access.read(f.who, ROOM)).toBe(true);
		if (revoke === "room") f.state.allowed = false;
		else f.viewer.roles = [];
		expect(await f.list()).toEqual([]);
		expect(await f.read()).toBeUndefined();
		expect(await f.claim()).toBeUndefined();
		expect(await f.native()).toBeDefined();
		expect(f.calls).toEqual([]);
		// A managed check must not rewrite the native delivery memo either.
		expect(await f.access.read(f.who, ROOM)).toBe(true);
	});
}

for (const operation of [
	"list",
	"read",
	"claim",
	"native",
	"receipt",
] as const) {
	test(`forget during the last login check vetoes ${operation}`, async () => {
		const f = await fixture();
		if (operation === "receipt") {
			expect(await f.native()).toBeUndefined();
			f.state.rechecks = 0;
		}
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		f.state.beforeAuth = async () => {
			if (f.state.rechecks === 3) {
				entered.resolve();
				await resume.promise;
			}
		};
		const pending = operation === "receipt" ? f.read() : f[operation]();
		await entered.promise;
		f.state.allowed = false;
		await f.access.forget({ principalId: "ada" });
		resume.resolve();
		const delivered = await pending;
		if (operation === "list") expect(delivered).toEqual([]);
		else if (operation === "native") expect(delivered).toBeDefined();
		else expect(delivered).toBeUndefined();
		expect(f.state.closes).toBe(operation === "receipt" ? 1 : 0);
	});
}

for (const operation of ["list", "read", "claim", "native"] as const) {
	test(`a role removed in place at the last login vetoes ${operation}`, async () => {
		const f = await fixture();
		f.state.beforeAuth = async () => {
			if (f.state.rechecks === 3) f.viewer.roles.length = 0;
		};
		const delivered = await f[operation]();
		expect(f.viewer.roles).toEqual([]);
		expect(f.calls).toEqual([]);
		expect(f.state.closes).toBe(0);
		if (operation === "list") expect(delivered).toEqual([]);
		else if (operation === "native") expect(delivered).toBe("unknown_prompt");
		else expect(delivered).toBeUndefined();
	});
}

/** Hold a real host delivery on a different reader's personalized buttons. */
async function blockDelivery({
	access,
	registry,
	sockets,
	state,
}: Awaited<ReturnType<typeof fixture>>) {
	const blocked = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const changed = Promise.withResolvers<void>();
	const frames: string[] = [];
	const follower: AppSocket = {
		principal: { id: "bea", name: "Bea" },
		speakerId: "token:bea",
		tier: "owner",
		roles: ["read"],
		actor: undefined,
		expiresAt: undefined,
		gated: false,
		visible: true,
		focus: ROOM,
		subscriptions: new Set([ROOM]),
		started: true,
	};
	sockets.setRoomReader((connection, room) => access.readNow(connection, room));
	sockets.add(follower, {
		data: follower,
		send: (message) => {
			const { type } = JSON.parse(String(message));
			frames.push(type);
			if (type === "room_changed") changed.resolve();
			return "sent";
		},
		close: () => {},
	});
	await access.of(
		{
			principalId: "bea",
			speakerId: follower.speakerId,
			name: "Bea",
			tier: follower.tier,
			roles: follower.roles,
		},
		ROOM,
	);
	state.beforeButtons = () => {
		blocked.resolve();
		return resume.promise;
	};
	const card = {
		id: "old",
		room: ROOM,
		title: "Earlier",
		body: "",
		buttons: [{ id: "open", label: "Open" }],
		createdAt: new Date(),
		updatedAt: new Date(),
	};
	const rooms = new HostRoomsService(
		partial<HostRoomsOptions>({
			registry,
			access,
			sockets,
			listed: new ListedKinds(),
			cards: partial<HostRoomsOptions["cards"]>({
				create: async () => card,
			}),
		}),
	);
	registry.provide({ rooms });
	await registry.rooms.card(ROOM, card);
	await blocked.promise;
	return { frames, resume: resume.resolve, changed: changed.promise };
}

for (const operation of [
	"list",
	"read",
	"claim",
	"native",
	"receipt",
] as const) {
	test(`changed(room) fences ${operation} before an earlier host delivery finishes`, async () => {
		const f = await fixture();
		if (operation === "receipt") {
			expect(await f.native()).toBeUndefined();
			f.state.rechecks = 0;
		}
		const delivery = await blockDelivery(f);
		const calls = [...f.calls];
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		f.state.beforeAuth = async () => {
			if (f.state.rechecks !== 3) return;
			entered.resolve();
			await resume.promise;
		};
		try {
			const pending = operation === "receipt" ? f.read() : f[operation]();
			await entered.promise;
			f.state.allowed = false;
			f.registry.rooms.changed(ROOM);
			resume.resolve();
			const delivered = await pending;
			expect(f.calls).toEqual(calls);
			expect(f.state.closes).toBe(operation === "receipt" ? 1 : 0);
			if (operation === "list") expect(delivered).toEqual([]);
			else if (operation === "native") expect(delivered).toBe("unknown_prompt");
			else expect(delivered).toBeUndefined();
			expect(delivery.frames).toEqual([]);
		} finally {
			resume.resolve();
			delivery.resume();
		}
		await delivery.changed;
		expect(delivery.frames).toEqual(["host_card", "room_changed"]);
	});
}

test("only a matching change rechecks a follower and interrupts their room watch", async () => {
	const f = await fixture();
	const delivery = await blockDelivery(f);
	const watch = f.access.watchRead("bea", new Set([ROOM]));
	let lookups = 0;
	f.state.beforeRead = async () => {
		lookups++;
	};
	try {
		f.registry.rooms.accessChanged("ada");
		f.registry.rooms.changed("app:board.private2");
		await new Promise<void>((done) => setImmediate(done));
		expect([watch.veto(), lookups]).toEqual([false, 0]);
		f.registry.rooms.changed(ROOM);
		expect(watch.veto()).toBe(true);
	} finally {
		watch.close();
		delivery.resume();
	}
	await delivery.changed;
	expect(lookups).toBe(1);
});

test("a follower still entitled to the earlier card keeps it when the recheck is slower than buttons", async () => {
	const f = await fixture();
	const delivery = await blockDelivery(f);
	const held = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	f.state.beforeRead = () => {
		entered.resolve();
		return held.promise;
	};
	try {
		f.registry.rooms.changed(ROOM);
		delivery.resume();
		await entered.promise;
		// Let the older buttons finish while the follower's new read is pending.
		await new Promise<void>((done) => setImmediate(done));
	} finally {
		held.resolve();
	}
	await delivery.changed;
	expect(delivery.frames).toEqual(["host_card", "room_changed"]);
});

test("the next room read cannot join or restore a grant from before changed(room)", async () => {
	const f = await fixture();
	const delivery = await blockDelivery(f);
	const held = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	f.state.beforeRead = () => {
		f.state.beforeRead = async () => {};
		entered.resolve();
		return held.promise;
	};
	try {
		const earlier = f.access.of(f.who, ROOM);
		await entered.promise;
		f.state.allowed = false;
		f.registry.rooms.changed(ROOM);
		const following = f.access.of(f.who, ROOM);
		held.resolve();
		expect(await following).toBeUndefined();
		expect(await earlier).toBeUndefined();
		expect(await f.access.of(f.who, ROOM)).toBeUndefined();
	} finally {
		held.resolve();
		delivery.resume();
	}
	await delivery.changed;
});

test("forget also vetoes a pending kind read before its result is known", async () => {
	const f = await fixture();
	await f.access.forget({ room: ROOM });
	f.state.beforeRead = async () => {
		f.state.beforeRead = async () => {};
		await f.access.forget({ room: ROOM });
	};
	expect(await f.claim()).toBeUndefined();
	expect(f.calls).toEqual([]);
});

test("an old host without a fresh read watch cannot opt its rooms in", async () => {
	const f = await fixture();
	f.registry.setAccess({ read: async () => true, readNow: () => true });
	expect(await f.list()).toEqual([]);
	expect(await f.claim()).toBeUndefined();
	expect(await f.native()).toBeDefined();
});

test("a failed close notification cannot strand an approved turn or repeat its callbacks", async () => {
	const f = await fixture();
	f.state.failClose = true;
	const receipt = await f.claim();
	expect(f.calls).toEqual([f.who.speakerId, f.command.ref]);
	expect(await f.result).toBe("approved");
	expect(receipt).toMatchObject({
		outcome: "approved",
		requestId: f.command.requestId,
	});
	expect(await f.claim()).toEqual(receipt);
	expect(f.state.closes).toBe(1);
	expect(f.calls).toEqual([f.who.speakerId, f.command.ref]);
});
