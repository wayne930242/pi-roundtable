import { afterEach, expect, jest, test } from "bun:test";
import {
	type ApprovalOptions,
	type ChannelKey,
	type PromptScope,
	SYSTEM_PRINCIPAL,
} from "pi-roundtable";
import { promptSlot } from "pi-roundtable/kit";
import { partial, silentLogger } from "pi-roundtable/testing";
import type { ClosedCard, ServerFrame } from "../api-types.ts";
import { Gate } from "../gate.ts";
import { HostAccess } from "../host/access.ts";
import type { Visitor } from "../visitors.ts";
import type { HostRoomKind } from "../web-app.ts";
import { type Answerer, OwnerDesk } from "./desk.ts";
import type { LiveAdmission, LiveApprovalHost } from "./live-approvals.ts";
import { SocketRoute, type SocketRouteOptions } from "./socket.ts";
import { answerCard } from "./socket-cards.ts";
import { type AppSocket, Sockets } from "./sockets.ts";

const ROOM = "app:board.private" as ChannelKey;
const ADA: Answerer = {
	principalId: "ada",
	speakerId: "token:ada",
	actor: { provider: "token", subject: "ada", name: "Ada" },
	name: "Ada",
	tier: "admin",
};
const scope: PromptScope = {
	principalId: ADA.principalId,
	speakerId: ADA.speakerId,
	tier: ADA.tier,
	escalate: "none",
};
const desks: OwnerDesk[] = [];
afterEach(() => {
	for (const desk of desks.splice(0)) desk.stop();
	jest.useRealTimers();
});

function fixture(ttlMs = 60_000, requester: PromptScope = scope) {
	const frames: ServerFrame[] = [];
	const closed: ClosedCard[] = [];
	const resumed: string[] = [];
	const seen: string[] = [];
	const state = {
		current: true,
		readable: true,
		gated: false,
		vetoed: false,
		host: true,
		visitor: {
			principal: { id: "ada", displayName: "Ada", disabled: false },
			speakerId: ADA.speakerId,
			tier: ADA.tier,
			roles: [],
		} as Visitor,
		lookup: async () => {},
	};
	const registry = {
		isHostRoom: () => state.host,
		frameHandler: () => undefined,
		steps: () => [
			{
				id: "link",
				label: "Link",
				required: true,
				done: async () => !state.gated,
				open: { page: "account" },
			},
		],
		waived: async () => false,
		access: new HostAccess({
			registry: {
				hostKindOf: () => ({
					id: "private",
					kind: partial<HostRoomKind>({
						access: async () => {
							const allowed = state.readable;
							await state.lookup();
							return allowed ? { read: true, act: false, send: [] } : undefined;
						},
					}),
				}),
			},
			sockets: { each: () => {} },
			logger: silentLogger(),
		}),
	};
	const gate = new Gate({ registry });
	const host: LiveApprovalHost = {
		registry,
		gate,
		authenticator: {
			recheck: async ({ session }) =>
				session === "session"
					? { visitor: structuredClone(state.visitor) }
					: { refusal: "gone", status: 403 },
		},
	};
	const desk = new OwnerDesk({
		liveApprovals: host,
		broadcast: (frame) => frames.push(frame),
		closed: (card) => {
			closed.push(card);
		},
		resume: (_room, _by, text) => {
			resumed.push(text);
		},
		graceMs: 60_000,
		ttlMs,
		namesOf: async (ids) => [...ids],
		logger: silentLogger(),
	});
	desks.push(desk);
	const login = {
		session: "session",
		watchSession: () => ({ veto: () => state.vetoed, close: () => {} }),
		veto: () => false,
	};
	const admission: LiveAdmission = { who: structuredClone(ADA), ...login };
	const origin = {
		source: "Guide",
		requester: "Ada",
		current: () => state.current,
	};
	const prompts = desk.prompts(ROOM, requester, origin);
	const confirm = (options?: ApprovalOptions, signal?: AbortSignal) =>
		prompts.confirm(
			"Send?",
			"Send note",
			signal,
			"admin",
			undefined,
			undefined,
			{
				approvedBy: (by) => seen.push(by.speakerId),
				approvedPrompt: (id) => seen.push(id),
				...options,
			},
		);
	const ref = () => {
		const frame = frames.findLast((f) => f.type === "prompt");
		if (frame?.type !== "prompt") throw new Error("no native card");
		return frame.prompt.id;
	};
	const native = (approved: boolean, prompt = ref()) =>
		answerCard(
			{ desk, registry },
			admission.who,
			{ type: "approval", prompt, approved },
			login,
		);
	const source = () => {
		expect(desk.liveApprovals).toBeDefined();
		if (!desk.liveApprovals) throw new Error("no live source");
		return desk.liveApprovals;
	};
	const decision = async (choice: "approve" | "decline" = "approve") => {
		const [card] = await source().list(admission);
		if (!card) throw new Error("card missing");
		return {
			ref: card.ref,
			generation: card.generation,
			revision: card.revision,
			requestId: crypto.randomUUID(),
			choice,
		};
	};
	function pauseRead() {
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		state.lookup = async () => {
			state.lookup = async () => {};
			entered.resolve();
			await resume.promise;
		};
		return { entered: entered.promise, resume: resume.resolve };
	}
	return {
		desk,
		prompts,
		confirm,
		ref,
		native,
		source,
		decision,
		admission,
		gate,
		registry,
		state,
		pauseRead,
		seen,
		frames,
		closed,
		resumed,
	};
}

test("native success claims before calling back, even if the callback tries another press", async () => {
	const f = fixture();
	let calls = 0;
	const result = f.confirm({
		approvedBy: () => {
			if (++calls === 1) f.desk.approve(ADA, f.ref(), true);
		},
	});
	expect(await f.native(true)).toBeUndefined();
	expect(calls).toBe(1);
	expect(await result).toBe("approved");
	expect(f.seen).toEqual([f.ref()]);
	expect(f.closed).toHaveLength(1);
});

test("a native press cannot spend a revoked login while room access is pending", async () => {
	const f = fixture();
	const result = f.confirm();
	const pause = f.pauseRead();
	const answer = f.native(true);
	await pause.entered;
	f.state.vetoed = true;
	pause.resume();
	expect(await answer).toBeDefined();
	expect(f.seen).toEqual([]);
	expect(f.closed).toEqual([]);
	f.state.vetoed = false;
	expect(await f.native(false)).toBeUndefined();
	expect(await result).toBe("declined");
});

for (const nativeFirst of [true, false]) {
	test(`native and projected decisions share the ${nativeFirst ? "native" : "projected"} winner`, async () => {
		const f = fixture();
		const result = f.confirm();
		const command = await f.decision(nativeFirst ? "decline" : "approve");
		expect(command.ref).toBe(f.ref());
		const pause = f.pauseRead();
		const projected = () => f.source().decide(f.admission, command);
		const loser = nativeFirst ? projected() : f.native(false);
		await pause.entered;
		const winner = nativeFirst ? await f.native(true) : await projected();
		pause.resume();
		const second = await loser;
		expect(nativeFirst ? winner : second).toBeUndefined();
		const receipt = nativeFirst ? second : winner;
		if (!receipt || typeof receipt === "string")
			throw new Error("no decision receipt");
		expect(receipt).toMatchObject({
			ref: command.ref,
			generation: command.generation,
			revision: 2,
			outcome: "approved",
			by: "Ada",
		});
		if (!nativeFirst)
			expect(receipt).toMatchObject({ requestId: command.requestId });
		expect(await result).toBe("approved");
		expect(await projected()).toEqual(receipt);
		expect(await f.source().read(f.admission, f.ref())).toEqual(receipt);
		expect(await f.source().list(f.admission)).toEqual([]);
		expect(f.seen).toEqual([ADA.speakerId, command.ref]);
		expect(f.closed).toHaveLength(1);
		expect(f.frames.map((frame) => frame.type)).toEqual([
			"prompt",
			"prompt_closed",
		]);
		expect(f.resumed).toEqual([]);
		f.state.readable = false;
		expect(await projected()).toBeUndefined();
		expect(await f.source().read(f.admission, f.ref())).toBeUndefined();
	});
}

test("a live projection is a detached native presentation, not an executable payload or a room grant", async () => {
	const f = fixture();
	const slot = promptSlot();
	const events: string[] = [];
	slot.bind(f.prompts, "Guide", async () => {
		events.push("flush");
	});
	const result = slot.prompts?.confirm(
		"Send?",
		"Note",
		undefined,
		"admin",
		{
			late: () => {
				events.push("late");
				return "unexpected report";
			},
		},
		{ action: "Send", tool: "note", input: { to: "team" } },
		{
			approvedBy: () => events.push("approval"),
		},
	);
	await Promise.resolve();
	expect(events).toEqual(["flush"]);
	expect(slot.waitedMs(Date.now() + 1000)).toBeGreaterThanOrEqual(1000);
	const [view] = await f.source().list(f.admission);
	expect(view).toMatchObject({
		ref: f.ref(),
		revision: 1,
		source: "Guide",
		requester: "Ada",
		frame: { id: f.ref(), title: "Send?", approval: { tool: "note" } },
	});
	expect(JSON.stringify(view)).not.toContain(ROOM);
	if (!view?.frame.approval) throw new Error("no details");
	view.frame.approval.input.to = "changed";
	expect(await f.source().read(f.admission, f.ref())).toMatchObject({
		frame: { approval: { input: { to: "team" } } },
	});
	const decline = await f.decision("decline");
	const receipt = await f.source().decide(f.admission, decline);
	expect(receipt).toMatchObject({
		outcome: "declined",
		requestId: decline.requestId,
	});
	expect(await result).toBe("declined");
	expect(slot.waitedMs(Date.now() + 1000)).toBe(slot.waitedMs());
	expect(events).toEqual(["flush"]);
	expect(f.resumed).toEqual([]);
	expect(f.closed).toHaveLength(1);
});

test("raw timeout cards still use their own words, stop and auto-continuation withdrawal outside the slot wait", async () => {
	const f = fixture();
	const slot = promptSlot();
	let flushed = false;
	slot.bind(f.prompts, "Guide", async () => {
		flushed = true;
	});
	const wording = {
		approve: "Continue",
		decline: "Stop",
		approved: "Continued",
		declined: "Stopped",
		footer: "Time",
	};
	for (const automatic of [false, true]) {
		const controller = new AbortController();
		const result = slot.cards?.confirm(
			"Time",
			"More?",
			undefined,
			"admin",
			undefined,
			undefined,
			{ purpose: "turn-timeout", wording, supersede: controller.signal },
		);
		expect(await f.source().read(f.admission, f.ref())).toMatchObject({
			frame: { purpose: "turn-timeout", wording },
		});
		expect(slot.waitedMs(Date.now() + 1000)).toBe(0);
		const stop = await f.decision("decline");
		if (automatic) controller.abort("continued automatically");
		expect(await f.source().decide(f.admission, stop)).toMatchObject({
			outcome: automatic ? "withdrawn" : "declined",
		});
		expect(await result).toBe(automatic ? "cancelled" : "declined");
	}
	expect(flushed).toBe(false);
	expect(f.resumed).toEqual([]);
});

for (const change of [
	"read",
	"gate",
	"tier",
	"principal",
	"speaker",
	"disabled",
	"session",
	"generation",
	"actor",
	"veto",
	"gate event",
	"failure",
]) {
	test(`a ${change} change across the host read prevents a claim`, async () => {
		const f = fixture();
		void f.confirm();
		const cmd = await f.decision();
		const pause = f.pauseRead();
		const deciding = f.source().decide(f.admission, cmd);
		await pause.entered;
		const { state, admission } = f;
		switch (change) {
			case "read":
				state.readable = false;
				break;
			case "gate":
				state.gated = true;
				break;
			case "tier":
				state.visitor.tier = "member";
				break;
			case "principal":
				state.visitor.principal.id = "other";
				break;
			case "speaker":
				state.visitor.speakerId = "token:other";
				break;
			case "disabled":
				state.visitor.principal.disabled = true;
				break;
			case "session":
				state.vetoed = true;
				break;
			case "generation":
				state.current = false;
				break;
			case "actor":
				if (admission.who.actor) admission.who.actor.subject = "other";
				break;
			case "veto":
				admission.veto = () => true;
				break;
			case "gate event":
				f.gate.changed("ada");
				break;
			case "failure":
				state.lookup = async () => {
					throw new Error("read failed");
				};
				break;
		}
		pause.resume();
		expect(await deciding).toBeUndefined();
		expect(f.seen).toEqual([]);
		expect(f.closed).toEqual([]);
		if (change !== "gate event") {
			expect(await f.source().list(admission)).toEqual([]);
			expect(await f.source().read(admission, f.ref())).toBeUndefined();
		}
	});
}

test("room read, private speaker, human identity and current card tier all intersect", async () => {
	const f = fixture();
	void f.confirm();
	const cmd = await f.decision();
	f.state.host = false;
	expect(await f.source().list(f.admission)).toEqual([]);
	f.state.host = true;
	for (const id of ["other", SYSTEM_PRINCIPAL]) {
		f.admission.who.principalId = id;
		f.state.visitor.principal.id = id;
		f.state.visitor.tier = "owner";
		f.admission.who.tier = "owner";
		expect(await f.source().list(f.admission)).toEqual([]);
		expect(await f.source().decide(f.admission, cmd)).toBeUndefined();
		expect(await f.native(false)).toBeDefined();
	}
	expect(f.closed).toEqual([]);
});

test("stale revisions, targets and generations cannot spend identical siblings", async () => {
	const f = fixture();
	const a = f.confirm();
	const cmd = await f.decision();
	const b = f.confirm();
	expect(await f.source().list(f.admission)).toHaveLength(2);
	for (const bad of [
		{ ...cmd, revision: 2 },
		{ ...cmd, ref: f.ref() },
		{ ...cmd, generation: crypto.randomUUID() },
	]) {
		expect(await f.source().decide(f.admission, bad)).toBeUndefined();
	}
	expect(f.desk.approve(ADA, cmd.ref, true)).toBeDefined();
	expect(f.closed).toEqual([]);
	expect(await f.source().decide(f.admission, cmd)).toMatchObject({
		outcome: "approved",
	});
	expect(await a).toBe("approved");
	expect(await f.native(false)).toBeUndefined();
	expect(await b).toBe("declined");
	expect(f.seen).toEqual([ADA.speakerId, cmd.ref]);
});

for (const outcome of ["cancelled", "expired", "withdrawn"]) {
	test(`${outcome} wins over an outstanding admission; a new card is independent`, async () => {
		jest.useFakeTimers();
		const f = fixture(1000);
		const abort = new AbortController();
		const withdraw = new AbortController();
		const result = f.confirm({ supersede: withdraw.signal }, abort.signal);
		const cmd = await f.decision();
		const pause = f.pauseRead();
		const decision = f.source().decide(f.admission, cmd);
		await pause.entered;
		if (outcome === "cancelled") abort.abort();
		else if (outcome === "withdrawn") withdraw.abort("replaced");
		else jest.setSystemTime(Date.now() + 1001);
		pause.resume();
		expect(await decision).toMatchObject({ outcome });
		expect(await result).toBe(outcome === "expired" ? "expired" : "cancelled");
		const next = f.confirm();
		expect(await f.source().decide(f.admission, cmd)).toMatchObject({
			outcome,
		});
		expect(f.closed).toHaveLength(1);
		expect(f.seen).toEqual([]);
		expect(await f.native(true)).toBeUndefined();
		expect(await next).toBe("approved");
		expect(f.seen).toEqual([ADA.speakerId, f.ref()]);
	});
}

test("crossing grace never turns a pending decision into a late report", async () => {
	jest.useFakeTimers();
	const f = fixture();
	const result = f.prompts.confirm("Coding", "Proceed?", undefined, "admin", {
		graceMs: 10,
		late: () => "report",
	});
	const cmd = await f.decision();
	const pause = f.pauseRead();
	const answer = f.source().decide(f.admission, cmd);
	await pause.entered;
	jest.advanceTimersByTime(10);
	expect(await result).toBe("pending");
	pause.resume();
	expect(await answer).toBeUndefined();
	expect(await f.source().list(f.admission)).toEqual([]);
	expect(await f.source().read(f.admission, cmd.ref)).toBeUndefined();
	expect(f.resumed).toEqual([]);
	expect(f.closed).toEqual([]);
	expect(await f.native(true)).toBeUndefined();
	expect(f.resumed).toEqual(["report"]);
});

test("a native press received before grace cannot become a late report during socket authentication", async () => {
	jest.useFakeTimers();
	const f = fixture();
	const auth = Promise.withResolvers<void>();
	const ready = Promise.withResolvers<void>();
	let paused = false;
	const route = new SocketRoute(
		partial<SocketRouteOptions>({
			origin: "https://app.example.test",
			rooms: partial<SocketRouteOptions["rooms"]>({}),
			conversations: partial<SocketRouteOptions["conversations"]>({}),
			desk: f.desk,
			registry: f.registry,
			gate: f.gate,
			sockets: new Sockets(silentLogger()),
			authenticator: {
				authenticate: async () => ({ refusal: "unused", status: 401 }),
				recheck: async () => {
					if (paused) await auth.promise;
					return { visitor: f.state.visitor };
				},
			},
			uploads: partial<SocketRouteOptions["uploads"]>({ maxBytes: 1 }),
			taskLedger: undefined,
			maxLifeMs: undefined,
			now: Date.now,
			recheckMs: 60_000,
			characterOf: undefined,
			opened: undefined,
			presence: undefined,
			audienceOf: () => ({ owners: true }),
			logger: silentLogger(),
		}),
	).route();
	const sent: ServerFrame[] = [];
	const socket = {
		data: {
			principal: { id: "ada", name: "Ada" },
			actor: ADA.actor,
			expiresAt: undefined,
			tier: ADA.tier,
			speakerId: ADA.speakerId,
			roles: [],
			gated: false,
			session: f.admission.session,
			watchSession: f.admission.watchSession,
			visible: false,
			focus: undefined,
			subscriptions: new Set<string>(),
		} satisfies AppSocket,
		send: (message: string | Uint8Array) => {
			sent.push(JSON.parse(String(message)));
			ready.resolve();
			return "sent" as const;
		},
		close: () => {},
	};
	try {
		route.open?.(socket);
		await ready.promise;
		const result = f.prompts.confirm("Coding", "Proceed?", undefined, "admin", {
			graceMs: 10,
			late: () => "report",
		});
		paused = true;
		const answer = route.message(
			socket,
			JSON.stringify({ type: "approval", prompt: f.ref(), approved: true }),
		);
		jest.advanceTimersByTime(10);
		expect(await result).toBe("pending");
		auth.resolve();
		await answer;
		expect(f.resumed).toEqual([]);
		expect(f.closed).toEqual([]);
		expect(sent.at(-1)).toMatchObject({ type: "refused", prompt: f.ref() });
	} finally {
		auth.resolve();
		route.close?.(socket, 1000, "");
	}
});

for (const options of [
	{ approvers: [] },
	{ speakerOnly: true, approvers: ["other"] },
]) {
	test(`a private speaker excluded by [${options.approvers}] gets no native or live card`, async () => {
		const f = fixture();
		const confirmed = f.confirm(options);
		expect(await f.source().list(f.admission)).toEqual([]);
		expect(f.frames).toEqual([]);
		expect(await confirmed).toBe("unavailable");
		expect(f.seen).toEqual([]);
		expect(f.closed).toEqual([]);
	});
}

test("an owner gets a native-only card for an empty approver list but a live card for an omitted list", async () => {
	const f = fixture(undefined, { ...scope, tier: "owner" });
	f.state.visitor.tier = "owner";
	f.admission.who.tier = "owner";
	const explicit = f.confirm({ approvers: [] });
	const ref = f.ref();
	expect(await f.source().list(f.admission)).toEqual([]);
	expect(await f.native(true, ref)).toBeUndefined();
	expect(await explicit).toBe("approved");
	expect(await f.native(false, ref)).toBeDefined();
	expect(f.seen).toEqual([ADA.speakerId, ref]);
	expect(f.closed).toHaveLength(1);

	const omitted = f.confirm();
	expect((await f.decision()).ref).toBe(f.ref());
	expect(await f.native(false)).toBeUndefined();
	expect(await omitted).toBe("declined");
});

test("no opt-in by inference: original audience rules, questions and plain producers remain native", async () => {
	const f = fixture();
	const legacy = f.desk.prompts(ROOM, scope);
	const result = legacy.confirm("Old", "Old", undefined, "admin");
	expect(await f.source().list(f.admission)).toEqual([]);
	expect(await f.native(true)).toBeUndefined();
	expect(await result).toBe("approved");
	for (const options of [
		{ approvers: ["ada"] },
		{ speakerOnly: true },
		{ speakerOnly: true, approvers: ["ada"] },
	]) {
		const confirmed = f.confirm(options);
		await Promise.resolve();
		expect(await f.source().list(f.admission)).toEqual([]);
		expect(await f.native(true)).toBeUndefined();
		expect(await confirmed).toBe("approved");
	}
	const question = f.prompts.ask("Which?", {
		question: "Which?",
		options: [],
		multi: false,
		allowOther: true,
	});
	expect(await f.source().list(f.admission)).toEqual([]);
	expect(f.desk.cancel(ADA, f.ref())).toBeUndefined();
	expect(await question).toBe("declined");
});
