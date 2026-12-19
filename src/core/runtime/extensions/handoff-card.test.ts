import { afterEach, expect, setSystemTime, test } from "bun:test";
import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type {
	Approval,
	ApprovedBy,
	Prompts,
} from "../../interactions/prompts.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { type HoldRule, holdChain } from "../../plugin-api/holds.ts";
import { OWNER_SPEAKER as owner, TEST_OWNER } from "../../testing/owner.ts";
import { toolTiers } from "../tool-tiers.ts";
import { ConfirmationGate } from "./confirmation-gate.ts";
import { approverOf } from "./gate-refusals.ts";
import { canonicalJson, CONFIRMATION_TTL_MS as day } from "./held-calls.ts";

const sam: Speaker = {
	id: "7",
	name: "Sam",
	principalId: "p_sam",
	tier: "member",
};
const linked = { ...sam, id: "other:7" };
const bo: Speaker = {
	...sam,
	id: "8",
	principalId: "p_bo",
	name: "Bo",
	tier: "admin",
};
const old = { line: "old-shared", options: { a: 1, b: 2 } };
const same = { options: { b: 2, a: 1 }, line: old.line };
const mine = { line: "old-private" };
const fresh = { line: "new" };
const turn = (speaker: Speaker) => ({
	toolTurn: () => ({ speaker }) as ToolTurn,
});
const prior = (): PendingConfirmation & { calls: [HeldCall, HeldCall] } => ({
	heldAt: new Date(Date.now() - 10_000),
	selectionId: "previous",
	principalId: bo.principalId,
	speakerId: bo.id,
	calls: [
		{ tool: "send", input: canonicalJson(old), action: "prior ordinary" },
		{
			tool: "send",
			input: canonicalJson(mine),
			action: "prior personal",
			originalPrincipalId: sam.principalId,
			speakerOnly: true,
			personalHold: { selectionId: "personal", heldAt: Date.now() - 20_000 },
		},
	],
});
function make(pending?: PendingConfirmation, rule: Partial<HoldRule> = {}) {
	return new ConfirmationGate(
		holdChain([
			{
				name: "send",
				describe: (_tool, args) => `send ${args.line}`,
				...rule,
			},
		]),
		TEST_OWNER,
		pending,
		{},
		toolTiers({ send: "member", post: "member" }),
	);
}
function handoff(gate: ConfirmationGate, who = owner, privateRoom = false) {
	gate.beginTurn(
		"task",
		"task-handoff",
		undefined,
		who,
		privateRoom,
		() => {
			throw new Error("a handoff cannot auto-approve");
		},
		true,
	);
}

type Card = Parameters<Prompts["confirm"]>;
function surface(confirm: Prompts["confirm"]) {
	const calls: Card[] = [];
	const prompts: Prompts = {
		ask: async () => undefined,
		confirm: (...args) => {
			calls.push(args);
			return confirm(...args);
		},
	};
	return { calls, ask: { prompts, asker: "infra" } };
}
function press(by?: ApprovedBy, id?: string) {
	return surface(async (...args) => {
		if (by) args[6]?.approvedBy?.(by);
		if (id) args[6]?.approvedPrompt?.(id);
		return "approved";
	});
}
afterEach(() => setSystemTime());

test("only distinct operations get cards; text and a restart still see exactly each original audience and clock", async () => {
	const before = prior();
	const gate = make(before, {
		describeInTurn: (_tool, args) => ({
			text: `send ${args.line}`,
			copy: { text: String(args.line) },
		}),
	});
	handoff(gate, sam);
	const first = press(approverOf(owner), "first");
	const second = press(approverOf(sam), "second");
	for (const args of [same, mine]) {
		const result = await gate.decide("send", args, first.ask, turn(sam));
		expect(result.refused).toBe("held");
		expect(result.reason).not.toContain("prior");
	}
	expect(first.calls).toEqual([]);
	const result = await gate.decide("send", fresh, first.ask, turn(sam));
	expect(result).toEqual({
		approvedBy: approverOf(owner),
		approvedPrompt: "first",
		approvedOnCard: true,
	});
	expect(first.calls[0]?.[5]).toMatchObject({
		action: "send new",
		tool: "send",
		input: fresh,
		copy: { text: "new" },
	});
	expect(JSON.stringify(first.calls)).not.toMatch(/old-|prior |p_bo/);
	expect(
		(await gate.decide("send", fresh, second.ask, turn(sam))).reason,
	).toBeDefined();
	expect(
		(await gate.decide("post", fresh, second.ask, turn(sam))).approvedPrompt,
	).toBe("second");
	expect(second.calls).toHaveLength(1);
	expect(second.calls[0]?.[5]?.tool).toBe("post");
	expect(gate.pending()).toEqual(before);
	gate.endTurn();
	const restored = make(gate.pending());
	expect(restored.releasable(bo)?.calls).toEqual([before.calls[0]]);
	expect(restored.releasable(linked)?.calls).toEqual([before.calls[1]]);
	expect(
		restored.pending(new Date(before.heldAt.getTime() + day))?.calls,
	).toEqual([before.calls[0]]);
	expect(
		restored.pending(new Date(before.heldAt.getTime() + day + 1)),
	).toBeUndefined();
	restored.beginTurn("human", true, undefined, bo, false, undefined, true);
	expect(
		(await restored.decide("send", same, undefined, turn(bo))).approvedBy,
	).toEqual(approverOf(bo));
	expect(
		(await restored.decide("send", fresh, undefined, turn(bo))).refused,
	).toBe("held");
});

test("no prompts after a plain turn, or immediately: neither path appends, refreshes or auto-approves", async () => {
	for (const intervening of [true, false]) {
		const gate = make(undefined, {
			describeInTurn: (_tool, args) =>
				args.line === mine.line
					? { text: "personal", approval: "speaker" }
					: "other",
		});
		gate.beginTurn("original", false, undefined, sam);
		await gate.decide("send", mine, undefined, turn(sam));
		gate.endTurn();
		const saved = structuredClone(gate.pending());
		if (intervening) {
			gate.beginTurn("plain", false, undefined, owner);
			gate.endTurn();
		}
		handoff(gate);
		expect(gate.hold("send", fresh)).toBeDefined();
		expect(
			(await gate.decide("send", fresh, undefined, turn(owner))).refused,
		).toBe("held");
		const card = press(approverOf(owner), "wrong");
		expect(
			(await gate.decide("send", mine, card.ask, turn(owner))).refused,
		).toBe("held");
		expect(card.calls).toEqual([]);
		gate.endTurn();
		expect(gate.pending()).toEqual(saved);
	}
});

test("even a rule that stopped holding the old key cannot run it on handoff; unrelated unheld calls still run", async () => {
	const gate = make(prior(), { describe: () => undefined });
	handoff(gate);
	expect(gate.hold("send", same)).toBeDefined();
	expect((await gate.decide("send", same)).refused).toBe("held");
	expect(await gate.decide("send", fresh)).toEqual({});
	expect(gate.hold("post", same)).toBeUndefined();
});

for (const outcome of [
	"declined",
	"cancelled",
	"unavailable",
	"expired",
	"pending",
	"error",
] as const) {
	test(`independent ${outcome} never offers text or a late release, even for personal holds`, async () => {
		for (const personal of [false, true]) {
			const before = prior();
			let declines = 0;
			const stop = new AbortController();
			const gate = make(before, {
				describeInTurn: () => ({
					text: "new",
					...(personal && { approval: "speaker" as const }),
					// A later human request gets a fresh hold, not the retired card's signal.
					supersede: stop.signal.aborted ? undefined : stop.signal,
					onDeclined: () => {
						declines++;
					},
				}),
			});
			handoff(gate, sam);
			const card = surface(async () => {
				if (outcome === "error") throw new Error("posting failed");
				return outcome;
			});
			const result = await gate.decide("send", fresh, card.ask, turn(sam));
			expect(card.calls).toHaveLength(1);
			expect(card.calls[0]?.[4]).toBeUndefined();
			expect(result.reason).toBeDefined();
			expect(result.reason).not.toMatch(
				/next message|card stays open|posting failed|prior |old-/,
			);
			expect(result.approvedOnCard).toBeUndefined();
			if (outcome === "declined" || outcome === "expired")
				expect(result.refused).toBe(outcome);
			expect(declines).toBe(outcome === "declined" ? 1 : 0);
			expect(gate.watching).toBe(0);
			gate.endTurn();
			stop.abort();
			card.calls[0]?.[6]?.approvedBy?.(approverOf(sam) as ApprovedBy);
			card.calls[0]?.[6]?.approvedPrompt?.("late");
			expect(gate.pending()).toEqual(before);
			gate.beginTurn("human", true, undefined, sam, false, undefined, true);
			expect(
				(await gate.decide("send", fresh, undefined, turn(sam))).refused,
			).toBe("held");
		}
	});
}

test("a card must be independently identifiable; one card id cannot release two different calls", async () => {
	const gate = make(prior());
	handoff(gate);
	for (const [line, by, id, ok] of [
		["none", approverOf(owner), undefined, false],
		["blank", approverOf(owner), " ", false],
		[
			"auto",
			{ ...(approverOf(owner) as ApprovedBy), auto: "yolo" },
			"automatic",
			false,
		],
		["first", approverOf(owner), "one", true],
		["reused", approverOf(owner), "one", false],
	] as const) {
		const card = press(by, id);
		const decision = await gate.decide("send", { line }, card.ask, turn(owner));
		expect(card.calls).toHaveLength(1);
		expect(!decision.reason).toBe(ok);
	}
});

test("an independent card applies personal, named, private and tier restrictions to the new operation only", async () => {
	for (const [personal, names, who, min, privateRoom, allowed] of [
		[true, [sam.principalId], linked, "member", false, true],
		[true, undefined, owner, "member", false, false],
		[true, [bo.principalId], sam, "member", false, false],
		[true, undefined, sam, "admin", false, false],
		[true, undefined, undefined, "member", true, false],
		[false, [bo.principalId], bo, "admin", false, true],
		[false, [bo.principalId], sam, "member", false, false],
		[false, [], owner, "owner", false, true],
		[false, undefined, sam, "admin", false, false],
		[false, undefined, bo, "member", false, false],
		[false, [bo.principalId], owner, "member", true, false],
		[false, undefined, owner, "member", true, false],
		[false, [sam.principalId], undefined, "member", true, true],
	] as const) {
		const before = prior();
		const gate = make(before, {
			describeInTurn: () =>
				personal ? { text: "new", approval: "speaker" } : "new",
			approversInTurn: () => names,
			approvalTier: () => min,
		});
		handoff(gate, sam, privateRoom);
		const card = press(approverOf(who), "independent");
		const result = await gate.decide("send", fresh, card.ask, turn(sam));
		expect(!result.reason).toBe(allowed);
		if (privateRoom && names?.some((name) => name === bo.principalId))
			expect(card.calls).toEqual([]);
		if (allowed) {
			expect(card.calls[0]?.[3]).toBe(min);
			expect(card.calls[0]?.[6]?.approvers).toEqual(names);
			expect(!!card.calls[0]?.[6]?.speakerOnly).toBe(personal);
		}
		expect(gate.pending()).toEqual(before);
	}
});

function delayed() {
	const answer = Promise.withResolvers<Approval>();
	const card = surface(async (...args) => {
		const result = await answer.promise;
		if (result === "approved") {
			args[6]?.approvedPrompt?.("answer");
			args[6]?.approvedBy?.(approverOf(owner) as ApprovedBy);
		}
		return result;
	});
	return { ...card, answer };
}

test("withdrawal of either request affects only its own card or saved row", async () => {
	for (const withdrawOld of [true, false]) {
		const original = new AbortController();
		const separate = new AbortController();
		const gate = make(undefined, {
			describeInTurn: (_tool, args) => ({
				text: `send ${args.line}`,
				approval: "speaker",
				supersede: args.line === mine.line ? original.signal : separate.signal,
			}),
		});
		const changes: (PendingConfirmation | undefined)[] = [];
		gate.onHeldChange = (batch) => changes.push(batch);
		gate.beginTurn("old", false, undefined, sam);
		await gate.decide("send", mine, undefined, turn(sam));
		gate.endTurn();
		const saved = structuredClone(gate.pending());
		handoff(gate);
		const card = delayed();
		const result = gate.decide("send", fresh, card.ask, turn(owner));
		expect(card.calls[0]?.[6]?.supersede).toBe(separate.signal);
		expect(gate.pending()).toEqual(saved);
		if (withdrawOld) original.abort();
		else separate.abort();
		card.answer.resolve("approved");
		const decision = await result;
		expect(decision.approvedOnCard === true).toBe(withdrawOld);
		if (!withdrawOld) expect(decision.refused).toBe("withdrawn");
		gate.endTurn();
		expect(gate.pending()).toEqual(withdrawOld ? undefined : saved);
		expect(changes).toEqual(withdrawOld ? [undefined] : []);
		original.abort();
		expect(changes).toEqual([undefined]);
		expect(gate.watching).toBe(0);
	}
});

for (const end of ["stop", "end", "abandon", "expire", "restart turn"]) {
	test(`a separate press after ${end} cannot release a call in another turn`, async () => {
		const before = prior();
		const gate = make(before);
		handoff(gate);
		const card = delayed();
		const stop = new AbortController();
		const deciding = gate.decide(
			"send",
			fresh,
			{ ...card.ask, signal: stop.signal },
			turn(owner),
		);
		expect(card.calls).toHaveLength(1);
		if (end === "stop") stop.abort();
		else if (end === "end") gate.endTurn();
		else if (end === "abandon") gate.abandon();
		else if (end === "expire") setSystemTime(new Date(Date.now() + day + 1));
		else handoff(gate, bo);
		card.answer.resolve("approved");
		const result = await deciding;
		expect(result.approvedOnCard).toBeUndefined();
		expect(result.reason).toBeDefined();
		expect(gate.pending()).toEqual(end === "expire" ? undefined : before);
	});
}

test("an open personal card stays live on its original clock and only its requester can spend its late press", async () => {
	const gate = make(undefined, {
		describeInTurn: (_tool, args) =>
			args.line === mine.line
				? { text: "old-private", approval: "speaker" }
				: "new",
	});
	gate.beginTurn("old", false, undefined, sam);
	const original = surface(async () => "pending");
	await gate.decide("send", mine, original.ask, turn(sam));
	gate.endTurn();
	const before = structuredClone(gate.pending());
	const wait = original.calls[0]?.[4];
	if (!wait) throw new Error("missing original late handler");
	handoff(gate);
	const other = press(approverOf(owner), "fresh");
	expect(
		(await gate.decide("send", fresh, other.ask, turn(owner))).approvedOnCard,
	).toBe(true);
	expect(gate.pending()).toEqual(before);
	expect(
		wait.late({
			kind: "approval",
			approved: true,
			approvedBy: approverOf(linked),
			by: linked.name,
			prompt: "old",
		}),
	).toContain("old-private");
	expect(
		(await gate.decide("send", mine, other.ask, turn(owner))).reason,
	).toBeDefined();
	expect(other.calls).toHaveLength(1);
	gate.endTurn();
	gate.beginTurn("human", false, undefined, linked, false, undefined, true);
	expect(
		(await gate.decide("send", mine, undefined, turn(linked))).approvedPrompt,
	).toBe("old");
	expect(gate.pending()).toBeUndefined();
});

test("simultaneous copies of a new operation cannot get two cards or exchange answers", async () => {
	const gate = make(prior(), { describeInTurn: async () => "new" });
	handoff(gate);
	const card = press(approverOf(owner), "fresh");
	const answers = await Promise.all(
		[fresh, { ...fresh }].map((input) =>
			gate.decide("send", input, card.ask, turn(owner)),
		),
	);
	expect(card.calls).toHaveLength(1);
	expect(answers.map((a) => a.approvedOnCard)).toEqual([true, undefined]);
	expect(answers[1]?.reason).toBeDefined();
});

test("previous card callbacks cannot borrow a handoff's speaker or add a message fallback to its batch", async () => {
	for (const answer of ["approved", "unavailable"] as const) {
		const gate = make(prior());
		gate.beginTurn("ordinary", false, undefined, bo);
		const saved = structuredClone(gate.pending());
		const card = delayed();
		const earlier = gate.decide("send", fresh, card.ask, turn(bo));
		expect(card.calls).toHaveLength(1);
		gate.endTurn();
		handoff(gate);
		card.answer.resolve(answer);
		expect((await earlier).reason).toBeDefined();
		expect(gate.pending()).toEqual(saved);
	}
});

test("a press from before the handoff cannot act after it either; the interrupted personal hold still needs its own card", async () => {
	const gate = make(undefined, {
		describeInTurn: () => ({ text: "send new", approval: "speaker" }),
	});
	gate.beginTurn("first", false, undefined, owner);
	const card = delayed();
	const earlier = gate.decide("send", fresh, card.ask, turn(owner));
	const saved = structuredClone(gate.pending());
	expect(saved?.calls[0]?.awaitingCard).toBe(true);
	gate.endTurn();
	handoff(gate, bo);
	gate.endTurn();
	gate.beginTurn("later", false, undefined, bo);
	card.answer.resolve("approved");
	expect((await earlier).reason).toBeDefined();
	expect(gate.pending()).toEqual(saved);
	expect(gate.releasable(owner)?.calls ?? []).toEqual([]);
	gate.endTurn();
	gate.beginTurn("retry", false, undefined, owner);
	const retry = press(approverOf(owner), "new-card");
	expect(
		(await gate.decide("send", fresh, retry.ask, turn(owner))).approvedPrompt,
	).toBe("new-card");
	expect(gate.pending()).toBeUndefined();
});

test("a previous lookup cannot add to the batch once a handoff takes over", async () => {
	const lookup = Promise.withResolvers<string>();
	const gate = make(prior(), { describeInTurn: () => lookup.promise });
	gate.beginTurn("human", false, undefined, bo);
	const saved = structuredClone(gate.pending());
	const stale = gate.decide("send", fresh, undefined, turn(bo));
	gate.endTurn();
	handoff(gate);
	lookup.resolve("send new");
	expect((await stale).reason).toBeDefined();
	expect(gate.pending()).toEqual(saved);
});

test("a handoff lookup cannot spend a human confirmation or open a card after its turn ends", async () => {
	const lookup = Promise.withResolvers<string>();
	const gate = make(prior(), { describeInTurn: () => lookup.promise });
	handoff(gate);
	const card = press(approverOf(owner), "stale");
	const result = gate.decide("send", fresh, card.ask, turn(owner));
	gate.endTurn();
	gate.beginTurn("next", false, undefined, bo);
	expect(gate.hold("send", fresh)).toContain("Held");
	gate.endTurn();
	gate.beginTurn("human", true, undefined, bo, false, undefined, true);
	lookup.resolve("send new");
	expect((await result).reason).toBeDefined();
	expect(card.calls).toHaveLength(0);
	expect(gate.hold("send", fresh)).toBeUndefined();
});
