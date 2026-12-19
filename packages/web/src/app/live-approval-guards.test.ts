import { afterEach, expect, test } from "bun:test";
import type { ChannelKey } from "pi-roundtable";
import { silentLogger } from "pi-roundtable/testing";
import { Gate } from "../gate.ts";
import { HostAccess } from "../host/access.ts";
import { viewerOf, WebAppRegistry } from "../web-app.ts";
import { OwnerDesk } from "./desk.ts";
import { answerCard } from "./socket-cards.ts";

const ROOM = "app:board.private1" as ChannelKey;
const desks: OwnerDesk[] = [];
afterEach(() => {
	for (const desk of desks.splice(0)) desk.stop();
});

async function fixture() {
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
	const admission = { who, veto: () => false };
	const state = {
		allowed: true,
		failClose: false,
		closes: 0,
		rechecks: 0,
		beforeAuth: async () => {},
		beforeRead: async () => {},
	};
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async (actual) => {
			const allowed = state.allowed && actual.roles.includes("read");
			await state.beforeRead();
			return allowed ? { read: true, act: false, send: [] } : undefined;
		},
	});
	const access = new HostAccess({
		registry,
		sockets: { each: () => {} },
		logger: silentLogger(),
	});
	registry.setAccess(access);
	const calls: string[] = [];
	const desk = new OwnerDesk({
		liveApprovals: {
			registry,
			gate: new Gate({ registry }),
			authenticator: {
				recheck: async () => {
					state.rechecks++;
					await state.beforeAuth();
					return { visitor: structuredClone(viewer) };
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
			{ source: "Guide", requester: "Ada", current: () => true },
		)
		.confirm(
			"Send?",
			"Send a note",
			undefined,
			"owner",
			{ late: () => "report" },
			undefined,
			{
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
