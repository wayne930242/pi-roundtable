import { afterEach, expect, jest, test } from "bun:test";
import type { Interaction, Message } from "discord.js";
import type {
	ManagedAdmission,
	ManagedApprovals,
	ManagedCard,
	ManagedRef,
} from "../plugin-api/managed-approvals.ts";
import { PrivateReplies } from "./managed-replies.ts";

const channel = "discord:100000000000000002";
const owner = "100000000000000001";
const firing = {
	kind: "schedule",
	channel,
	speaker: { id: owner, name: "Ada", principalId: owner, tier: "owner" },
	turnId: "one",
	occasion: { kind: "schedule", proof: "occurrence" },
} as const;
interface Body {
	embeds: { description: string }[];
	components: { components: { custom_id: string }[] }[];
}
function button(body: Body | undefined, action: string) {
	const id = body?.components
		.flatMap((row) => row.components)
		.find((b) => b.custom_id.endsWith(`:${action}`))?.custom_id;
	if (!id) throw new Error(`Missing ${action}`);
	return id;
}
function card(ref: string): ManagedCard {
	return {
		ref,
		generation: `generation:${ref}`,
		message: `Operation ${ref}`,
		phase: "open",
		target: `stop:${ref}`,
		source: "source",
		presenter: "source",
		requester: owner,
		heldAt: Date.now(),
		expiresAt: Date.now() + 60_000,
	};
}
const fault = new Error("unavailable");
async function unavailable(): Promise<never> {
	throw fault;
}
const views: PrivateReplies[] = [];
afterEach(async () => {
	for (const view of views.splice(0)) await view.close();
	jest.useRealTimers();
});
// Synchronous test ports: flush their promises without a real clock or network.
async function settle() {
	for (let step = 0; step < 20; step++) await Promise.resolve();
}
function fixture(...cards: ManagedCard[]) {
	const calls: { ref: string; generation: string; action: string }[] = [];
	const edits: Body[] = [];
	const reads: string[] = [];
	const port = {
		active: true,
		read: async (ref: string) => cards.find((c) => c.ref === ref),
		control: async (_key: ManagedRef): Promise<string | undefined> => undefined,
		edit: async (body: Body) => {
			edits.push(body);
		},
		decided: async () => {},
	};
	const replies = new PrivateReplies(owner, () => ({
		identity: owner,
		principalId: owner,
		surface: "discord",
		current: () => port.active,
	}));
	views.push(replies);
	let publish = () => {};
	const service: Pick<
		ManagedApprovals,
		"read" | "control" | "decide" | "stop" | "watch"
	> = {
		watch(handler) {
			publish = handler;
			return () => {
				publish = () => {};
			};
		},
		async read(_, ref) {
			reads.push(ref);
			return structuredClone(await port.read(ref));
		},
		async control(_, key) {
			const target = await port.control(key);
			return target ? { target } : undefined;
		},
		async decide(admission, { ref, generation, choice }) {
			record(admission, ref, generation, choice);
			await port.decided();
			return undefined;
		},
		async stop(admission, { ref, generation, target }) {
			record(admission, ref, generation, target);
			return undefined;
		},
	};
	function record(
		a: ManagedAdmission,
		ref: string,
		generation: string,
		action: string,
	) {
		calls.push({ ref, generation, action });
		if (!a.current()) return;
		const item = cards.find((c) => c.ref === ref);
		if (!item) throw new Error("Wrong key");
		item.phase = action === "decline" ? "declined" : "stopped";
		item.target = undefined;
	}
	replies.connect(service as ManagedApprovals);
	const attach = replies.take(channel, {
		chunks: ["Waiting"],
		scheduledApprovals: replies.handoff(firing, cards),
	});
	if (!attach) throw new Error("Missing handoff");
	const message = {
		id: "reply",
		edit: (body: Body) => port.edit(body),
	} as unknown as Message;
	return {
		port,
		calls,
		edits,
		reads,
		post: () => attach(message),
		close: () => replies.close(),
		publish: () => publish(),
		button: (action: string) => button(edits.at(-1), action),
		click: (customId: string) =>
			replies.handle({
				isButton: () => true,
				customId,
				channelId: channel.slice(8),
				guildId: null,
				user: { id: owner },
				message,
				deferUpdate: async () => {},
			} as unknown as Interaction),
	};
}

test("a failed sibling lookup preserves only the displayed page and its decline", async () => {
	const h = fixture(card("a"), card("b"));
	await h.post();
	const old = h.button("approve");
	const decline = h.button("decline");
	const read = h.port.read;
	h.port.read = unavailable;
	h.publish();
	await settle();
	expect(h.reads.at(-1)).toBe("b");
	h.port.read = read;
	await h.click(decline);
	await h.click(h.button("next"));
	await h.click(old);
	await h.click(h.button("approve"));
	expect(h.calls).toEqual([
		{ ref: "a", generation: "generation:a", action: "decline" },
		{ ref: "b", generation: "generation:b", action: "approve" },
	]);
	expect(h.edits.at(-1)?.components).toEqual([]);
});

test("a control lookup exception preserves a Stop-only reply for the exact target", async () => {
	const h = fixture(card("a"));
	h.port.read = async () => undefined;
	h.port.control = async () => "target";
	await h.post();
	const stop = h.button("stop");
	h.port.control = unavailable;
	h.publish();
	await settle();
	h.port.control = async () => "target";
	await h.click(stop);
	expect(h.calls).toEqual([
		{ ref: "a", generation: "generation:a", action: "target" },
	]);
});

for (const loss of ["absent", "inactive", "generation", "expired"]) {
	test(`a failed lookup followed by ${loss} retires even if access returns`, async () => {
		const h = fixture(card("a"));
		await h.post();
		const old = h.button("approve");
		const read = h.port.read;
		h.port.read = unavailable;
		h.publish();
		await settle();
		if (loss === "inactive") h.port.active = false;
		else if (loss === "absent") h.port.read = async () => undefined;
		else if (loss === "generation")
			h.port.read = async () => ({ ...card("a"), generation: "other" });
		else
			h.port.read = async () => ({
				...card("a"),
				phase: "expired",
				target: undefined,
			});
		await h.click(old);
		expect(h.calls).toEqual([]);
		expect(h.edits.at(-1)?.components).toEqual([]);
		const count = h.reads.length;
		h.port.active = true;
		h.port.read = read;
		h.publish();
		await h.click(old);
		await settle();
		expect(h.reads).toHaveLength(count);
		expect(h.calls).toEqual([]);
	});
}

test("the last notification may be Web decline: reconcile it even without a click", async () => {
	jest.useFakeTimers();
	const a = card("a");
	const h = fixture(a);
	await h.post();
	const old = h.button("approve");
	const read = h.port.read;
	a.phase = "declined";
	a.target = undefined;
	h.port.read = unavailable;
	h.publish();
	await settle();
	h.port.read = read;
	jest.advanceTimersByTime(60_000);
	await settle();
	expect(h.edits.at(-1)?.components).toEqual([]);
	await h.click(old);
	expect(h.calls).toEqual([]);
	expect(jest.getTimerCount()).toBe(0);
});

test("a lost decision response followed by a failed refresh never retries the effect", async () => {
	jest.useFakeTimers();
	const h = fixture(card("a"));
	await h.post();
	const old = h.button("approve");
	const read = h.port.read;
	h.port.decided = async () => {
		h.port.read = unavailable;
		throw fault;
	};
	await expect(h.click(old)).rejects.toThrow(fault);
	h.port.read = read;
	jest.advanceTimersByTime(60_000);
	await settle();
	expect(h.edits.at(-1)?.components).toEqual([]);
	await h.click(old);
	expect(h.calls).toEqual([
		{ ref: "a", generation: "generation:a", action: "approve" },
	]);
});

test("a lasting outage cannot keep an expired view or timer alive", async () => {
	jest.useFakeTimers();
	const h = fixture(card("a"));
	await h.post();
	h.port.read = unavailable;
	h.publish();
	await settle();
	jest.advanceTimersByTime(61_000);
	await settle();
	expect(h.edits.at(-1)?.components).toEqual([]);
	expect(jest.getTimerCount()).toBe(0);
	const count = h.reads.length;
	h.publish();
	await settle();
	expect(h.reads).toHaveLength(count);
});

test("a superseded read that rejects cannot discard a newer navigation", async () => {
	const h = fixture(card("a"), card("b"));
	await h.post();
	const first = h.button("approve");
	const paused = Promise.withResolvers<ManagedCard>();
	const read = h.port.read;
	h.port.read = () => paused.promise;
	h.publish();
	await settle();
	h.port.read = read;
	h.publish();
	const navigation = h.click(h.button("next"));
	await settle();
	paused.reject(fault);
	await navigation;
	expect(h.edits.at(-1)?.embeds[0]?.description).toBe("Operation b");
	await h.click(first);
	await h.click(h.button("decline"));
	expect(h.calls).toEqual([
		{ ref: "b", generation: "generation:b", action: "decline" },
	]);
});

for (const applied of [false, true]) {
	test(`an ambiguous page edit (applied=${applied}) disarms both pages and clears the same reply`, async () => {
		const h = fixture(card("a"), card("b"));
		await h.post();
		const first = h.button("approve");
		const edit = h.port.edit;
		let second = "";
		h.port.edit = async (body) => {
			h.port.edit = edit;
			second = button(body, "approve");
			if (applied) await edit(body);
			h.publish();
			throw fault;
		};
		await h.click(h.button("next"));
		expect(second).not.toBe(first);
		expect(h.edits.at(-1)).toMatchObject({ components: [], embeds: [] });
		await h.click(first);
		await h.click(second);
		expect(h.calls).toEqual([]);
	});
}

test("a press made during an ambiguous edit cannot spend the previous page", async () => {
	const h = fixture(card("a"), card("b"));
	await h.post();
	const old = h.button("approve");
	const editing = Promise.withResolvers<void>();
	const edit = h.port.edit;
	h.port.edit = async (body) => {
		h.port.edit = edit;
		await edit(body);
		await editing.promise;
	};
	const navigation = h.click(h.button("next"));
	await settle();
	const press = h.click(old);
	await settle();
	editing.reject(fault);
	await Promise.all([navigation, press]);
	expect(h.calls).toEqual([]);
});

test("failed cleanup cannot expose a binding after either first edit or revocation", async () => {
	for (const initial of [true, false]) {
		const h = fixture(card("a"));
		const edit = h.port.edit;
		if (!initial) {
			await h.post();
			h.port.active = false;
		}
		let attempts = 0;
		h.port.edit = async (body) => {
			attempts++;
			if (body.components.length) await edit(body);
			throw fault;
		};
		if (initial) await h.post();
		else h.publish();
		await settle();
		expect(attempts).toBe(2);
		const count = h.reads.length;
		h.port.active = true;
		h.publish();
		await h.click(h.button("approve"));
		await settle();
		expect(h.calls).toEqual([]);
		expect(h.reads).toHaveLength(count);
	}
});

test("a navigation that reached Discord before a failed refresh accepts only the new page", async () => {
	const h = fixture(card("a"), card("b"));
	await h.post();
	const old = h.button("approve");
	const read = h.port.read;
	const edit = h.port.edit;
	h.port.edit = async (body) => {
		h.port.edit = edit;
		await edit(body);
		h.port.read = unavailable;
		h.publish();
	};
	await h.click(h.button("next"));
	await settle();
	h.port.read = read;
	await h.click(old);
	await h.click(h.button("approve"));
	expect(h.calls).toEqual([
		{ ref: "b", generation: "generation:b", action: "approve" },
	]);
});

test("when only Stop remains, losing it completely retires the direct controls permanently", async () => {
	const h = fixture(card("a"));
	await h.post();
	const approve = h.button("approve");
	const stop = h.button("stop");
	const read = h.port.read;
	h.port.read = async () => undefined;
	h.port.control = async () => "stop:a";
	h.publish();
	await settle();
	expect(h.button("stop")).toBe(stop);
	await h.click(approve);
	h.port.control = unavailable;
	h.publish();
	await settle();
	h.port.control = async () => undefined;
	h.publish();
	await settle();
	expect(h.edits.at(-1)?.components).toEqual([]);
	h.port.read = read;
	h.publish();
	await h.click(stop);
	await h.click(approve);
	expect(h.calls).toEqual([]);
});

test("a control replacement cannot inherit the prior Stop button", async () => {
	const a = card("a");
	const h = fixture(a);
	await h.post();
	const old = h.button("stop");
	a.target = "different";
	h.publish();
	await settle();
	await h.click(old);
	expect(h.calls).toEqual([]);
	await h.click(h.button("stop"));
	expect(h.calls).toEqual([
		{ ref: "a", generation: "generation:a", action: "different" },
	]);
});

test("only the final part offers a decision, including after a failed page lookup", async () => {
	const a = card("a");
	a.message = "a".repeat(2000);
	const h = fixture(a);
	await h.post();
	const next = h.button("next");
	const read = h.port.read;
	h.port.read = unavailable;
	await h.click(next);
	h.port.read = read;
	await h.click(next.replace(/:next$/, ":approve"));
	expect(h.calls).toEqual([]);
	await h.click(next);
	await h.click(h.button("approve"));
	expect(h.calls).toEqual([
		{ ref: "a", generation: "generation:a", action: "approve" },
	]);
});

async function outage(h: ReturnType<typeof fixture>) {
	h.publish();
	await settle();
	jest.advanceTimersByTime(6_000);
	await settle();
}

for (const projection of ["control", "queued", "dispatched"] as const) {
	for (const wake of ["press", "timer"]) {
		test(`${projection} Stop survives six seconds offline; ${wake} restores only the same Stop`, async () => {
			jest.useFakeTimers();
			const a = card("a");
			const h = fixture(a);
			const read = h.port.read;
			h.port.read = async () => undefined;
			h.port.control = async () => a.target;
			await h.post();
			const stop = h.button("stop");
			if (projection === "control") h.port.control = unavailable;
			else {
				a.phase = projection;
				a.expiresAt = Date.now() - 1;
				h.port.read = read;
				h.publish();
				await settle();
				expect(h.button("stop")).toBe(stop);
				h.port.read = unavailable;
			}
			await outage(h);
			if (projection === "control") h.port.control = async () => a.target;
			else h.port.read = read;
			if (wake === "timer") {
				const reads = h.reads.length;
				jest.advanceTimersByTime(9_000);
				await settle();
				expect(h.reads.length).toBeGreaterThan(reads);
				expect(jest.getTimerCount()).toBe(0);
			}
			expect(h.calls).toEqual([]);
			await Promise.all([h.click(stop), h.click(stop)]);
			await h.click(stop);
			expect(h.calls).toEqual([
				{ ref: "a", generation: a.generation, action: "stop:a" },
			]);
			expect(h.edits.at(-1)?.components).toEqual([]);
			expect(jest.getTimerCount()).toBe(0);
		});
	}
}

for (const applied of [true, false]) {
	test(`a lost same-Stop edit response (applied=${applied}) never reopens the decision`, async () => {
		jest.useFakeTimers();
		const a = card("a");
		const h = fixture(a);
		await h.post();
		const approve = h.button("approve");
		const decline = h.button("decline");
		const stop = h.button("stop");
		const edit = h.port.edit;
		h.port.edit = async (body) => {
			h.port.edit = edit;
			if (applied) await edit(body);
			throw fault;
		};
		a.phase = "queued";
		h.publish();
		await settle();
		await h.click(approve);
		await h.click(decline);
		expect(h.button("stop")).toBe(stop);
		await h.click(stop);
		expect(h.calls.map((c) => c.action)).toEqual(["stop:a"]);
		expect(jest.getTimerCount()).toBe(0);
	});
}

for (const action of ["approve", "stop"]) {
	test(`a failing sibling cannot block a fresh ${action} on the visible operation`, async () => {
		const h = fixture(card("a"), card("b"));
		await h.post();
		const id = h.button(action);
		const read = h.port.read;
		h.port.read = (ref) => (ref === "b" ? unavailable() : read(ref));
		h.publish();
		await settle();
		await h.click(id);
		expect(h.calls).toEqual([
			{
				ref: "a",
				generation: "generation:a",
				action: action === "stop" ? "stop:a" : action,
			},
		]);
	});
}

for (const terminal of [true, false]) {
	test(`a sibling's Stop returns without another event (terminal focus=${terminal})`, async () => {
		jest.useFakeTimers();
		const h = fixture(card("a"), card("b"));
		await h.post();
		if (terminal) await h.click(h.button("decline"));
		const read = h.port.read;
		h.port.read = (ref) => (ref === "b" ? unavailable() : read(ref));
		await outage(h);
		h.port.read = read;
		jest.advanceTimersByTime(9_000);
		await settle();
		await h.click(h.button("next"));
		const stop = h.button("stop");
		await Promise.all([h.click(stop), h.click(stop)]);
		expect(h.calls.filter((c) => c.ref === "b")).toEqual([
			{ ref: "b", generation: "generation:b", action: "stop:b" },
		]);
		expect(jest.getTimerCount()).toBe(0);
	});
}

test("a delayed open snapshot does not renew either answer past expiry", async () => {
	jest.useFakeTimers();
	const a = card("a");
	a.expiresAt = Date.now() + 7_000;
	const h = fixture(a);
	await h.post();
	const approve = h.button("approve");
	const decline = h.button("decline");
	h.port.read = unavailable;
	await outage(h);
	const pending = Promise.withResolvers<ManagedCard>();
	h.port.read = () => pending.promise;
	const click = h.click(approve);
	await settle();
	jest.advanceTimersByTime(2_000);
	pending.resolve(a);
	await click;
	await h.click(decline);
	expect(h.calls).toEqual([]);
	expect(jest.getTimerCount()).toBe(0);
});

for (const end of ["closed", "revoked", "finished", "replaced", "timeout"]) {
	test(`a delayed control cannot restore the old Stop after ${end}`, async () => {
		jest.useFakeTimers();
		const h = fixture(card("a"));
		h.port.read = async () => undefined;
		h.port.control = async () => "target";
		await h.post();
		const stop = h.button("stop");
		h.port.control = unavailable;
		await outage(h);
		const delayed = Promise.withResolvers<string>();
		h.port.control = () => delayed.promise;
		const press = h.click(stop);
		await settle();
		expect(h.reads).toHaveLength(4);
		if (end === "revoked") h.port.active = false;
		if (end === "timeout") jest.advanceTimersByTime(60_000);
		const closing = end === "closed" && h.close();
		if (end === "finished" || end === "replaced") {
			h.port.control = async () => (end === "finished" ? undefined : "new");
			h.publish();
		}
		delayed.resolve("target");
		await Promise.all([press, closing]);
		h.port.active = true;
		h.port.control = async () => "target";
		h.publish();
		await h.click(stop);
		await settle();
		expect(h.calls).toEqual([]);
		expect(jest.getTimerCount()).toBe(0);
		if (end === "closed") expect(h.edits).toHaveLength(1);
		else if (end === "replaced") expect(h.button("stop")).not.toBe(stop);
		else expect(h.edits.at(-1)?.components).toEqual([]);
	});
}

test("persistent control failure uses a finite budget even under repeated invalidations", async () => {
	jest.useFakeTimers();
	const h = fixture(card("a"));
	h.port.read = async () => undefined;
	h.port.control = async () => "target";
	await h.post();
	const stop = h.button("stop");
	h.port.control = unavailable;
	await outage(h);
	expect(jest.getTimerCount()).toBe(1);
	for (let i = 0; i < 6; i++) {
		h.publish();
		await h.click(stop);
		jest.advanceTimersByTime(5_000);
		await settle();
	}
	expect(jest.getTimerCount()).toBe(0);
	expect(h.edits.at(-1)?.components).toEqual([]);
	const count = h.reads.length;
	h.port.control = async () => "target";
	h.publish();
	await h.click(stop);
	expect(h.reads).toHaveLength(count);
	expect(h.calls).toEqual([]);
});

test("no delayed first display, even when a handoff arrives after close", async () => {
	const h = fixture(card("a"));
	const read = h.port.read;
	h.port.read = unavailable;
	await h.post();
	h.port.read = read;
	h.publish();
	await settle();
	expect(h.edits).toEqual([]);
	const late = fixture(card("b"));
	await late.close();
	await late.post();
	expect(late.edits).toEqual([]);
});

test("close cancels recovery and fences a late rejection", async () => {
	jest.useFakeTimers();
	const h = fixture(card("a"));
	await h.post();
	const old = h.button("approve");
	h.port.read = unavailable;
	h.publish();
	await settle();
	const paused = Promise.withResolvers<ManagedCard>();
	h.port.read = () => paused.promise;
	h.publish();
	await settle();
	expect(h.reads).toHaveLength(3);
	const closing = h.close();
	paused.reject(fault);
	await closing;
	await h.click(old);
	expect(h.calls).toEqual([]);
	expect(h.edits).toHaveLength(1);
	expect(jest.getTimerCount()).toBe(0);
});
