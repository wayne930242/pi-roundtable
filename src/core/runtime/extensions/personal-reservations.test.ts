import { afterEach, expect, setSystemTime, test } from "bun:test";
import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type {
	Approval,
	Prompts,
	PromptWait,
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
	principalId: "p_sam",
	tier: "member",
	name: "Sam",
};
const bo = { ...sam, principalId: "p_bo" };
const linked = { ...sam, id: "other:9" };
const input = { line: "α", payload: { b: ["one", "two"], a: 7 } };
const same = { payload: { a: 7, b: ["one", "two"] }, line: "α" };
const turn = (speaker: Speaker) => ({
	toolTurn: () => ({ speaker }) as ToolTurn,
});
const rule: HoldRule = {
	name: "send",
	describe: () => undefined,
	describeInTurn: (_tool, args) => ({
		text: `send ${args.line}`,
		approval: "speaker",
	}),
};
const make = (pending?: PendingConfirmation, hold = rule) =>
	new ConfirmationGate(
		holdChain([hold]),
		TEST_OWNER,
		pending,
		{},
		toolTiers({ send: "member", bash: "member" }),
	);
const begin = (
	gate: ConfirmationGate,
	speaker: Speaker,
	confirmed: boolean | "task-handoff" = false,
) =>
	gate.beginTurn(
		speaker.id,
		confirmed,
		undefined,
		speaker,
		false,
		() => approverOf(speaker),
		true,
	);
const call = (
	gate: ConfirmationGate,
	who: Speaker,
	args: Record<string, unknown> = input,
) => gate.decide("send", args, undefined, turn(who));
const now = Date.UTC(2026, 2, 3);
const at = (offset: number) => setSystemTime(new Date(now + offset));
afterEach(() => setSystemTime());

function ask(answer: Approval) {
	const waits: PromptWait[] = [];
	return {
		card: {
			asker: "agent",
			prompts: {
				ask: async () => undefined,
				confirm: async (...args: Parameters<Prompts["confirm"]>) => {
					if (args[4]) waits.push(args[4]);
					return answer;
				},
			},
		},
		late: (who: Speaker, approved = true) =>
			waits[0]?.late({
				kind: "approval",
				approved,
				by: who.name,
				approvedBy: approverOf(who),
				prompt: "press",
			}),
		waits,
	};
}

for (const path of ["sync", "async", "newly unheld"] as const) {
	test(`a canonical reservation applies before ${path} policy and does not match unrelated tools or arrays`, async () => {
		const old: HeldCall = {
			tool: "send",
			input: canonicalJson(input),
			action: "PRIVATE",
			speakerOnly: true,
		};
		const gate = make(
			{
				selectionId: "before",
				principalId: sam.principalId,
				heldAt: new Date(),
				calls: [old],
			},
			{
				name: "new",
				describe: () => (path === "newly unheld" ? undefined : "ordinary"),
			},
		);
		begin(gate, owner);
		const reason =
			path === "sync"
				? gate.hold("send", same)
				: (await call(gate, owner, same)).reason;
		expect(reason).toContain("original speaker");
		expect(reason).not.toContain("PRIVATE");
		expect(gate.pending()?.calls).toEqual([old]);
		expect(
			(
				await call(gate, owner, {
					...input,
					payload: { a: 7, b: ["two", "one"] },
				})
			).reason,
		).toBeUndefined();
		expect(
			(await gate.decide("other", same, undefined, turn(owner))).reason,
		).toBeUndefined();
	});
}

test("a legacy sandbox reservation binds only a known requester; a fresh request may replace one nobody can confirm", async () => {
	for (const principalId of [sam.principalId, "", undefined, "system"]) {
		const gate = make(
			{
				selectionId: "before",
				principalId,
				heldAt: new Date(),
				calls: [
					{
						tool: "bash",
						input: canonicalJson(input),
						action: "PRIVATE",
						holdClasses: ["runner-shell.write"],
					},
				],
			},
			{ name: "ordinary", describe: () => "ordinary" },
		);
		begin(gate, owner);
		const result = await gate.decide("bash", same, undefined, turn(owner));
		expect(!!result.approvedBy).toBe(principalId !== sam.principalId);
	}
});

test("an open card starts the original clock and a delayed response cannot renew it", async () => {
	at(0);
	const gate = make();
	begin(gate, sam);
	const answer = Promise.withResolvers<Approval>();
	const opened = Promise.withResolvers<void>();
	const prompts: Prompts = {
		ask: async () => undefined,
		confirm: async () => {
			opened.resolve();
			return answer.promise;
		},
	};
	const deciding = gate.decide(
		"send",
		input,
		{ asker: "agent", prompts },
		turn(sam),
	);
	await opened.promise;
	const held = structuredClone(gate.pending());
	at(day - 20);
	answer.resolve("pending");
	await deciding;
	expect(held?.heldAt.getTime()).toBe(now);
	at(day + 1);
	expect(gate.pending()).toBeUndefined();
});

test("only a linked requester may retry on a real card, without extending the first hold", async () => {
	at(0);
	const gate = make();
	begin(gate, sam);
	await call(gate, sam);
	gate.endTurn();
	at(day - 1000);
	begin(gate, linked);
	const prompts: Prompts = {
		ask: async () => undefined,
		confirm: async (_t, _m, _s, _tier, _w, _d, options) => {
			expect(options?.speakerOnly).toBe(true);
			options?.approvedBy?.({
				principalId: linked.principalId,
				speakerId: linked.id,
				name: linked.name,
			});
			options?.approvedPrompt?.("second-card");
			return "approved";
		},
	};
	const granted = await gate.decide(
		"send",
		same,
		{ asker: "agent", prompts },
		turn(linked),
	);
	expect(granted.approvedPrompt).toBe("second-card");
	expect(granted.approvedBy).toEqual(approverOf(linked));
	expect(gate.pending()).toBeUndefined();
});

test("filtering a restored mixed batch never changes the default requester of its unmarked calls", () => {
	const gate = make({
		selectionId: "agent",
		heldAt: new Date(),
		principalId: sam.principalId,
		speakerId: sam.id,
		calls: [
			{ tool: "send", input: "{}", action: "A", speakerOnly: true },
			{
				tool: "send",
				input: canonicalJson(input),
				action: "B",
				speakerOnly: true,
				originalPrincipalId: bo.principalId,
			},
		],
	});
	begin(gate, owner);
	expect(gate.releasable(bo)?.calls.map((c) => c.action)).toEqual(["B"]);
	expect(gate.releasable(linked)?.calls.map((c) => c.action)).toEqual(["A"]);
});

test("a personal release cannot reassign an unrelated ordinary action to the next requester", async () => {
	const gate = make(
		{
			selectionId: "agent",
			heldAt: new Date(),
			principalId: bo.principalId,
			speakerId: bo.id,
			calls: [
				{ tool: "send", input: "{}", action: "B" },
				{
					tool: "send",
					input: canonicalJson(input),
					action: "A",
					speakerOnly: true,
					originalPrincipalId: sam.principalId,
				},
			],
		},
		{ name: "ordinary", describe: () => "other" },
	);
	gate.beginTurn("agent", true, undefined, linked, false, undefined, true);
	expect(gate.hold("send", { new: true })).toContain("Held");
	gate.endTurn();
	const after = make(gate.pending());
	expect(after.releasable(linked)?.calls.map((c) => c.action)).toEqual([
		"other",
	]);
	expect(after.releasable(bo)?.calls.map((c) => c.action)).toEqual(["B"]);
});

test("partial release, append and repeat do not move either personal deadline", async () => {
	at(0);
	const gate = make();
	begin(gate, sam);
	await call(gate, sam);
	gate.endTurn();
	at(day - 1000);
	begin(gate, bo, true);
	await call(gate, bo, { line: "B" });
	gate.endTurn();
	const restored = make(gate.pending());
	begin(restored, linked);
	await call(restored, linked, same);
	expect(restored.pending()?.calls).toHaveLength(2);
	at(day);
	expect(restored.pending()?.calls.map((c) => c.action)).toEqual(["send B"]);
	at(2 * day - 1000);
	expect(restored.pending()).toBeUndefined();
});

test("withdrawing a personal operation after unrelated turns removes and persists only that operation", async () => {
	const cancel = new AbortController();
	const gate = make(undefined, {
		...rule,
		describeInTurn: (_tool, args) => ({
			text: `send ${args.line}`,
			approval: "speaker",
			supersede: args.line === "α" ? cancel.signal : undefined,
		}),
	});
	const changes: (PendingConfirmation | undefined)[] = [];
	gate.onHeldChange = (held) => changes.push(structuredClone(held));
	begin(gate, sam);
	await call(gate, sam);
	gate.endTurn();
	begin(gate, bo);
	await call(gate, bo, { line: "B" });
	gate.endTurn();
	begin(gate, owner, "task-handoff");
	expect((await call(gate, owner, { line: "unrelated" })).refused).toBe("held");
	gate.endTurn();
	cancel.abort();
	expect(changes.map((p) => p?.calls.map((c) => c.action))).toEqual([
		["send B"],
	]);
	expect(gate.watching).toBe(0);
	begin(gate, bo, true);
	expect((await call(gate, bo, { line: "B" })).approvedBy).toEqual(
		approverOf(bo),
	);
});

test("late decline, withdrawal, expiry and stale callbacks cannot touch a replacement", async () => {
	for (const end of ["withdraw", "decline", "expire"]) {
		at(0);
		const cancel = new AbortController();
		const gate = make(undefined, {
			...rule,
			describeInTurn: () => ({
				text: "private",
				approval: "speaker",
				supersede: cancel.signal.aborted ? undefined : cancel.signal,
			}),
		});
		begin(gate, sam);
		const a = ask("pending");
		await gate.decide("send", input, a.card, turn(sam));
		gate.endTurn();
		expect(gate.releasable(sam)?.calls ?? []).toEqual([]);
		expect(a.late(owner, false)).toBeUndefined();
		expect(gate.pending()?.calls).toHaveLength(1);
		if (end === "withdraw") cancel.abort();
		else if (end === "decline")
			expect(a.late(linked, false)).toContain("declined");
		else at(day + 1);
		expect(gate.pending()).toBeUndefined();
		begin(gate, bo);
		await call(gate, bo);
		expect(a.late(linked)).toBeUndefined();
		expect(gate.releasable(bo)?.calls).toHaveLength(1);
	}
});

test("a delayed personal card survives restart as a reservation, never as a proven press", async () => {
	const gate = make();
	begin(gate, sam);
	const a = ask("pending");
	await gate.decide("send", input, a.card, turn(sam));
	gate.endTurn();
	const restored = make(gate.pending());
	gate.abandon();
	expect(a.late(linked)).toBeUndefined();
	begin(restored, owner);
	const replacement = ask("approved");
	expect(
		(await restored.decide("send", same, replacement.card, turn(owner)))
			.refused,
	).toBe("held");
	expect(replacement.waits).toEqual([]);
	expect(restored.releasable(linked)?.calls ?? []).toEqual([]);
});

for (const answer of [
	"unavailable",
	"expired",
	"declined",
	"cancelled",
] as const) {
	test(`a personal prompt that was ${answer} keeps only a live request and cannot answer late`, async () => {
		const gate = make();
		begin(gate, sam);
		const a = ask(answer);
		await gate.decide("send", input, a.card, turn(sam));
		gate.endTurn();
		expect(a.late(linked)).toBeUndefined();
		begin(gate, owner);
		expect(!!gate.pending()).toBe(
			answer === "unavailable" || answer === "expired",
		);
	});
}

test("seed 7331: personal reservations match a first-request clock across 80 interleaved retries, handoffs and restarts", async () => {
	let seed = 7331;
	const pick = (n: number) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return (seed >>> 8) % n;
	};
	let elapsed = 0;
	let gate = make();
	const expected = new Map<string, { principal: string; at: number }>();
	for (let i = 0; i < 80; i++) {
		elapsed += pick(6) * 3_600_000;
		at(elapsed);
		for (const [id, entry] of expected)
			if (elapsed - entry.at >= day) expected.delete(id);
		if (pick(4) === 0) gate = make(gate.pending());
		const who = [sam, bo, linked, owner][pick(4)] ?? owner;
		const id = `δοκιμή\n"${pick(5)}`;
		const handoff = pick(5) === 0 && expected.size > 0;
		begin(gate, who, handoff ? "task-handoff" : false);
		await call(gate, who, { line: id });
		if (!handoff && !expected.has(id))
			expected.set(id, { principal: who.principalId, at: elapsed });
		gate.endTurn();
		for (const actor of [sam, bo, owner]) {
			expect(gate.releasable(actor)?.calls.map((c) => c.input) ?? []).toEqual(
				Array.from(expected).flatMap(([line, entry]) =>
					entry.principal === actor.principalId
						? [canonicalJson({ line })]
						: [],
				),
			);
		}
	}
});
