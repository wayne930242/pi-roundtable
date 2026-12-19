import { describe, expect, test } from "bun:test";
import { mayApprove } from "../../agents/team-approval.ts";
import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type {
	ApprovedBy,
	Prompts,
	PromptWait,
} from "../../interactions/prompts.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { type HoldRule, holdChain } from "../../plugin-api/holds.ts";
import { OWNER_SPEAKER as owner, TEST_OWNER } from "../../testing/owner.ts";
import { toolTiers } from "../tool-tiers.ts";
import { ConfirmationGate } from "./confirmation-gate.ts";
import { approverOf } from "./gate-refusals.ts";

const sam: Speaker = {
	id: "7",
	name: "Sam",
	principalId: "p_sam",
	tier: "admin",
};
const linked = { ...sam, id: "other-surface:8" };
const ada = { ...sam, principalId: "p_ada" };
const tiers = toolTiers({ send: "member", bash: "member" });
const restricted: HoldRule = {
	name: "personal",
	describe: () => undefined,
	describeInTurn: (tool) =>
		tool === "send" ? { text: "send", approval: "speaker" } : "ordinary",
};
const make = (pending?: PendingConfirmation, rule = restricted) =>
	new ConfirmationGate(holdChain([rule]), TEST_OWNER, pending, {}, tiers);
const inTurn = (speaker?: Speaker) => ({
	toolTurn: () => ({ speaker }) as ToolTurn,
});
const decide = (gate: ConfirmationGate, who?: Speaker, prompts?: Prompts) =>
	gate.decide("send", {}, prompts && { prompts, asker: "helper" }, inTurn(who));
const start = (gate: ConfirmationGate, who?: Speaker, confirmed = false) =>
	gate.beginTurn("s", confirmed, undefined, who, false, undefined, true);
const row = (calls: HeldCall[], principalId?: string): PendingConfirmation => ({
	selectionId: "s",
	heldAt: new Date(),
	calls,
	speakerId: sam.id,
	...(principalId !== undefined && { principalId }),
});
const shell = {
	tool: "bash",
	input: "{}",
	action: "run",
	holdClasses: ["shell.rm", "runner-shell.rm"],
};

async function held(rule = restricted) {
	const gate = make(undefined, rule);
	start(gate, sam);
	expect((await decide(gate, sam)).refused).toBe("held");
	gate.endTurn();
	const pending = gate.pending();
	if (!pending) throw new Error("missing hold");
	return pending;
}

describe("the original requester, not an owner or substitute", () => {
	test("a later rule can restrict an earlier description", async () => {
		const gate = new ConfirmationGate(
			holdChain([
				{ name: "first", describe: () => "first reason" },
				restricted,
			]),
			TEST_OWNER,
			undefined,
			{},
			tiers,
		);
		start(gate, sam);
		await decide(gate, sam);
		expect(gate.pending()?.calls[0]).toMatchObject({
			action: "first reason",
			speakerOnly: true,
		});
		expect(gate.releasable(owner)?.calls).toEqual([]);
	});

	test("team admission and replay agree on the intersection with named approvers and tiers", async () => {
		const failures: string[] = [];
		for (const names of [
			undefined,
			[],
			[ada.principalId],
			[sam.principalId, ada.principalId],
		]) {
			const pending = await held({
				...restricted,
				approvalTier: () => "admin",
				approversInTurn: () => names,
			});
			for (const actor of [
				owner,
				ada,
				linked,
				{ ...linked, tier: "member" as const },
				{ ...owner, principalId: sam.principalId },
			]) {
				const allowed =
					actor.principalId === sam.principalId &&
					actor.tier !== "member" &&
					(!names || names.includes(sam.principalId) || actor.tier === "owner");
				const gate = make(pending);
				if (
					mayApprove(tiers, actor, pending) !== allowed ||
					Boolean(gate.releasable(actor)?.calls.length) !== allowed
				)
					failures.push(`${actor.principalId}:${actor.tier}:${names}`);
			}
		}
		expect(failures).toEqual([]);
	});

	test("legacy runner classes need a verified principal; other old holds keep their surface-id fallback", () => {
		for (const holdClasses of [["runner-shell"], shell.holdClasses]) {
			const call = { ...shell, holdClasses };
			for (const principal of [undefined, "", " ", "system"]) {
				const pending = row([call], principal);
				for (const actor of [
					owner,
					sam,
					{ ...owner, principalId: principal ?? owner.principalId },
				]) {
					expect(mayApprove(tiers, actor, pending)).toBe(false);
					expect(make(pending).releasable(actor)?.calls).toEqual([]);
				}
			}
			const pending = row([call], sam.principalId);
			expect(mayApprove(tiers, linked, pending)).toBe(true);
			expect(make(pending).releasable(undefined)?.calls).toEqual([]);
			expect(make(pending).releasable(owner)?.calls).toEqual([]);
		}
		const ordinary = row([
			{ ...shell, holdClasses: ["shell.rm", "not-runner-shell.rm"] },
		]);
		expect(mayApprove(tiers, sam, ordinary)).toBe(true);
		expect(mayApprove(tiers, owner, ordinary)).toBe(true);
	});

	test("an unidentified or system speaker needs a fresh request, not an owner's yes", async () => {
		for (const speaker of [undefined, { ...owner, principalId: "system" }]) {
			const gate = make();
			start(gate, speaker);
			const result = await decide(gate, speaker);
			expect(result.refused).toBe("held");
			expect(result.reason).toContain("fresh request");
			expect(result.reason).not.toContain("make the same call");
			expect(gate.releasable(owner)?.calls).toEqual([]);
			expect(gate.releasable(speaker)?.calls).toEqual([]);
		}
	});

	test("a partial approval and another speaker's new hold do not reassign an old or unidentified request", async () => {
		for (const principal of [sam.principalId, undefined]) {
			const plain = { tool: "ordinary", input: "{}", action: "ordinary" };
			const gate = make(row([plain, shell], principal));
			expect(gate.releasable(owner)?.calls).toEqual([plain]);
			start(gate, owner, true);
			await decide(gate, owner);
			const reopened = make(structuredClone(gate.pending()));
			expect(reopened.releasable(owner)?.calls.map((c) => c.tool)).toEqual([
				"send",
			]);
			expect(reopened.releasable(linked)?.calls.map((c) => c.tool)).toEqual(
				principal ? ["bash"] : [],
			);
		}
	});

	test("a confirmed grant cannot be spent after a tighter audience, higher tier or newly personal policy", async () => {
		for (const rule of [
			{ ...restricted, approversInTurn: () => [ada.principalId] },
			{ ...restricted, approvalTier: () => "owner" as const },
		]) {
			const gate = make(await held(), rule);
			start(gate, linked, true);
			expect((await decide(gate, linked)).refused).toBe("held");
		}
		const ordinary = await held({
			...restricted,
			describeInTurn: () => "ordinary",
		});
		const gate = make(ordinary);
		start(gate, owner, true);
		expect((await decide(gate, owner)).refused).toBe("held");
	});

	test("a retained sandbox request cannot turn into an owner auto-approval on the same replay", async () => {
		const gate = make(row([shell], sam.principalId));
		gate.beginTurn(
			"s",
			true,
			undefined,
			owner,
			false,
			() => approverOf(owner),
			true,
		);
		const replay = await gate.decide("bash", {}, undefined, inTurn(owner));
		expect(replay.refused).toBe("held");
		expect(replay.approvedBy).toBeUndefined();
		expect(gate.releasable(owner)?.calls).toEqual([]);
	});

	test("a stale grant is not the new turn speaker's even if the caller mutates the speaker reference", async () => {
		const gate = make(await held());
		const actor = { ...sam };
		start(gate, actor, true);
		actor.principalId = ada.principalId;
		expect((await decide(gate, actor)).refused).toBe("held");
	});
});

function card(by?: ApprovedBy) {
	let late: PromptWait["late"] | undefined;
	const prompts: Prompts = {
		confirm: async (_t, _m, _s, _tier, _w, _d, options) => {
			if (by) options?.approvedBy?.(by);
			options?.approvedPrompt?.("press");
			return "approved";
		},
		ask: async () => undefined,
	};
	const delayed: Prompts = {
		...prompts,
		confirm: async (_t, _m, _s, _tier, wait) => {
			late = wait?.late;
			return "pending";
		},
	};
	return {
		prompts,
		delayed,
		answer: () =>
			late?.({
				kind: "approval",
				approved: true,
				by: "Sam",
				prompt: "press",
				...(by && { approvedBy: by }),
			}),
	};
}

test("a private or shared card cannot substitute a named approver, an owner or an unreported identity", async () => {
	for (const actor of [owner, ada, undefined]) {
		for (const isPrivate of [false, true]) {
			const gate = make(undefined, {
				...restricted,
				approversInTurn: () => [sam.principalId, ada.principalId],
			});
			gate.beginTurn("s", false, undefined, sam, isPrivate);
			const result = await decide(gate, sam, card(approverOf(actor)).prompts);
			expect(result.refused).toBe("held");
			expect(result.approvedPrompt).toBeUndefined();
		}
	}
});

test("a late answer from anyone but the original requester produces no instruction or grant", async () => {
	for (const actor of [owner, ada, undefined]) {
		const gate = make();
		const { delayed, answer } = card(approverOf(actor));
		start(gate, sam);
		await decide(gate, sam, delayed);
		gate.endTurn();
		expect(answer()).toBeUndefined();
		start(gate, sam);
		expect((await decide(gate, sam)).refused).toBe("held");
	}
});

test("a real late press follows the principal, not an owner or a demoted speaker, exactly once", async () => {
	const gate = make(undefined, { ...restricted, approvalTier: () => "admin" });
	const { delayed, answer } = card(approverOf(linked));
	start(gate, sam);
	await decide(gate, sam, delayed);
	gate.endTurn();
	expect(answer()).toContain("Make this call");
	for (const actor of [owner, { ...sam, tier: "member" as const }]) {
		start(gate, actor);
		expect((await decide(gate, actor)).refused).toBe("held");
		gate.endTurn();
	}
	start(gate, sam);
	expect(await decide(gate, sam)).toEqual({
		approvedBy: approverOf(linked),
		approvedPrompt: "press",
	});
	expect((await decide(gate, sam)).refused).toBe("held");
});
