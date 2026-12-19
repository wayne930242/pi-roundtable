import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { mayApprove } from "../../agents/team-approval.ts";
import type { PendingConfirmation } from "../../domain/conversation.ts";
import { messages } from "../../i18n/index.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type {
	ApprovalOptions,
	Prompts,
	PromptWait,
} from "../../interactions/prompts.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import {
	type HoldContext,
	type HoldRule,
	holdChain,
} from "../../plugin-api/holds.ts";
import { runnerShellRule } from "../../runner/runner-holds.ts";
import { runnerTiers } from "../../runner/runner-tiers.ts";
import { describeDb, openTestStore } from "../../testing/database.ts";
import { FakeRunner } from "../../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	MEMBER,
	runnerHost,
	turn,
	WS,
} from "../../testing/fixtures/runner-host.ts";
import { useTestLocale } from "../../testing/locale.ts";
import { OWNER_SPEAKER as owner, TEST_OWNER } from "../../testing/owner.ts";
import { PendingConfirmationStore } from "../pending-confirmation-store.ts";
import { toolTiers } from "../tool-tiers.ts";
import { ConfirmationGate } from "./confirmation-gate.ts";
import { approverOf } from "./gate-refusals.ts";
import { yoloApprover } from "./yolo.ts";

useTestLocale();
beforeAll(() => useTestLocale());

const context: HoldContext = { runner: true, workspace: WS };
const tiers = toolTiers();
const channel = "web:c1";
const linked = { ...MEMBER, id: "other:7" };
const substitute = { ...MEMBER, principalId: "p_other" };
const input = { command: "echo note > /outside.txt" };
const throwing: HoldRule = {
	name: "lookup",
	describe: () => {
		throw new Error("lookup unavailable");
	},
};
const rejecting: HoldRule = {
	...throwing,
	describeInTurn: async () => {
		throw new Error("lookup rejected");
	},
};
const waiting: HoldRule = {
	...throwing,
	describeInTurn: () => new Promise<undefined>(() => {}),
};
const good: HoldRule = { name: "first", describe: () => "first reason" };
const make = (
	rules: readonly HoldRule[],
	pending?: PendingConfirmation,
	place = context,
) =>
	new ConfirmationGate(
		holdChain(rules),
		TEST_OWNER,
		pending,
		place,
		runnerTiers(tiers, "member"),
		undefined,
		20,
	);
const inTurn = (speaker?: Speaker) => ({
	toolTurn: (signal: AbortSignal) => ({ speaker, signal }) as ToolTurn,
});
const decide = (gate: ConfirmationGate, speaker?: Speaker, prompts?: Prompts) =>
	gate.decide(
		"bash",
		input,
		prompts && { prompts, asker: "helper" },
		inTurn(speaker),
	);

async function held(rules: readonly HoldRule[]) {
	const gate = make(rules);
	gate.beginTurn("guest", false, undefined, MEMBER);
	expect((await decide(gate, MEMBER)).refused).toBe("held");
	gate.endTurn();
	const pending = gate.pending();
	if (!pending) throw new Error("missing hold");
	return pending;
}

describe("a personal runner hold beside another rule", () => {
	for (const [label, rule, first, generic] of [
		["throw before", throwing, true, true],
		["throw after", throwing, false, false],
		["reject before", rejecting, true, true],
		["reject after", rejecting, false, false],
		["timeout before", waiting, true, true],
		["timeout after", waiting, false, true],
		["successful description before", good, true, false],
		["successful description after", good, false, false],
	] as const) {
		test(label, async () => {
			const pending = await held(
				first ? [rule, runnerShellRule] : [runnerShellRule, rule],
			);
			expect(pending.calls[0]?.action).toBe(
				generic
					? messages().holdGeneric("bash")
					: first
						? "first reason"
						: runnerShellRule.describe("bash", input, context),
			);
			expect(mayApprove(tiers, owner, pending, "member")).toBe(false);
			expect(mayApprove(tiers, linked, pending, "member")).toBe(true);
			expect(mayApprove(tiers, linked, pending, "admin")).toBe(false);
			expect(pending.calls[0]?.speakerOnly).toBe(true);
		});
	}

	test("an unidentified requester needs a fresh request", async () => {
		const gate = make([throwing, runnerShellRule]);
		gate.beginTurn("guest", false);
		expect((await decide(gate)).reason).toContain("fresh request");
		expect(gate.releasable(owner)?.calls).toEqual([]);
	});

	test("a named substitute, owner or missing press identity cannot approve on a card", async () => {
		const names = [MEMBER.principalId, substitute.principalId];
		for (const actor of [owner, substitute, undefined, linked]) {
			const gate = make([
				{ ...rejecting, approversInTurn: () => names },
				runnerShellRule,
			]);
			gate.beginTurn("guest", false, undefined, MEMBER);
			let seen: ApprovalOptions | undefined;
			const by = approverOf(actor);
			const prompts: Prompts = {
				ask: async () => undefined,
				confirm: async (
					_title,
					_message,
					_signal,
					_tier,
					_wait,
					_details,
					options,
				) => {
					seen = options;
					if (by) options?.approvedBy?.(by);
					return "approved";
				},
			};
			const result = await decide(gate, MEMBER, prompts);
			expect(result.refused).toBe(actor === linked ? undefined : "held");
			expect(result.approvedBy).toEqual(actor === linked ? by : undefined);
			expect(seen).toMatchObject({ speakerOnly: true, approvers: names });
		}
	});

	test("a late approval follows only its principal and is spent once", async () => {
		const gate = make([runnerShellRule, waiting]);
		let late: PromptWait["late"] | undefined;
		const prompts: Prompts = {
			ask: async () => undefined,
			confirm: async (_title, _message, _signal, _tier, wait) => {
				late = wait?.late;
				return "pending";
			},
		};
		gate.beginTurn("guest", false, undefined, MEMBER);
		expect((await decide(gate, MEMBER, prompts)).refused).toBe("pending");
		gate.endTurn();
		const press = (who: Speaker) =>
			late?.({
				kind: "approval",
				approved: true,
				by: who.name,
				approvedBy: approverOf(who),
				prompt: "card",
			});
		expect(press(owner)).toBeUndefined();
		expect(press(linked)).toContain("Make this call");
		for (const actor of [owner, MEMBER]) {
			gate.beginTurn("guest", false, undefined, actor, false, undefined, true);
			const result = await decide(gate, actor);
			if (actor === owner) expect(result.refused).toBe("held");
			else {
				expect(result.approvedPrompt).toBe("card");
				expect((await decide(gate, actor)).refused).toBe("held");
			}
			gate.endTurn();
		}
	});

	test("a stricter live policy stops a message grant even if both descriptions failed", async () => {
		const pending = await held([throwing, runnerShellRule]);
		for (const restriction of [
			{ approvalTier: () => "admin" as const },
			{ approversInTurn: () => [substitute.principalId] },
			{ approversInTurn: () => Promise.reject(new Error("no names")) },
		]) {
			const gate = make(
				[{ ...rejecting, ...restriction }, runnerShellRule],
				pending,
			);
			gate.beginTurn("guest", true, undefined, linked);
			expect((await decide(gate, linked)).refused).toBe("held");
			expect(gate.releasable(linked)?.calls).toEqual([]);
			expect(gate.releasable(owner)?.calls).toEqual([]);
		}
	});
});

function auto(speaker: Speaker) {
	return yoloApprover({
		channel,
		speaker,
		modes: {
			peek: () => ({ yolo: true, longRunning: false }),
			autoApproved: () => undefined,
		},
		autonomy: {
			yolo: { allow: [runnerShellRule.name, throwing.name], card: [] },
		},
	});
}

test("a failed hold survives a handoff and cannot become the owner's automatic approval", async () => {
	const pending = await held([throwing, runnerShellRule]);
	const gate = make([runnerShellRule], pending);
	gate.beginTurn("guest", "task-handoff", undefined, owner, false, auto(owner));
	expect((await decide(gate, owner)).refused).toBe("held");
	expect(gate.pending()).toEqual(pending);
	gate.endTurn();
	gate.beginTurn("guest", true, undefined, owner, false, auto(owner));
	expect((await decide(gate, owner)).refused).toBe("held");
	expect(gate.releasable(linked)?.calls).toEqual(pending.calls);
});

test("a generic owner hold stays manual and ordinary, a successful one can still use yolo", async () => {
	for (const rules of [
		[throwing, runnerShellRule],
		[runnerShellRule, waiting],
	]) {
		const gate = make(rules);
		gate.beginTurn("guest", false, undefined, owner, false, auto(owner));
		expect((await decide(gate, owner)).refused).toBe("held");
		expect(gate.pending()?.calls[0]?.holdClasses).toBeUndefined();
		expect(
			gate.releasable({ ...owner, principalId: "p_second" })?.calls,
		).toHaveLength(1);
	}
	const gate = make([runnerShellRule]);
	gate.beginTurn("guest", false, undefined, owner, false, auto(owner));
	expect((await decide(gate, owner)).approvedBy?.auto).toBe("yolo");
});

test("no reservation by name, host workspace or unheld runner input", async () => {
	for (const [rules, place, args] of [
		[
			[
				throwing,
				{ name: runnerShellRule.name, describe: () => "in the runner" },
			],
			context,
			input,
		],
		[[throwing, runnerShellRule], { workspace: WS }, input],
		[[throwing, runnerShellRule], context, { command: "echo note" }],
	] as const) {
		const gate = make(rules, undefined, place);
		gate.beginTurn("guest", false, undefined, MEMBER);
		expect(
			(await gate.decide("bash", args, undefined, inTurn(MEMBER))).refused,
		).toBe("held");
		expect(gate.releasable(owner)?.calls).toHaveLength(1);
	}
	const gate = make([runnerShellRule]);
	gate.beginTurn("guest", false, undefined, MEMBER);
	expect(
		await gate.decide(
			"bash",
			{ command: "echo note" },
			undefined,
			inTurn(MEMBER),
		),
	).toEqual({});
	expect(gate.pending()).toBeUndefined();
});

test("exact inspection never treats failure as a policy or as unheld", async () => {
	for (const rule of [throwing, rejecting, waiting]) {
		const gate = make([rule, runnerShellRule]);
		let unheld = false;
		expect(
			await gate.inspectExact("bash", input, {
				...inTurn(MEMBER),
				unheld: () => {
					unheld = true;
				},
			}),
		).toBeUndefined();
		expect(unheld).toBe(false);
	}
});

describeDb("restoring a failed runner description in a new runtime", () => {
	afterEach(disposeRunnerHosts);
	for (const actor of [owner, linked]) {
		test(`replay by ${actor.id}`, async () => {
			const confirmations = await openTestStore(PendingConfirmationStore);
			const runner = new FakeRunner();
			try {
				await confirmations.save(
					channel,
					await held([throwing, runnerShellRule]),
				);
				const runtime = await runnerHost({
					agentTools: "full",
					runner,
					confirmations,
					steps: [
						fauxAssistantMessage([fauxToolCall("bash", input)], {
							stopReason: "toolUse",
						}),
						fauxAssistantMessage("done"),
					],
				});
				const restored = await runtime.heldActions(channel);
				expect(restored?.principalId).toBe(MEMBER.principalId);
				const result = await runtime.runTurn({
					...turn(["bash"]),
					speaker: actor,
					confirmed: true,
					byMessage: true,
				});
				expect(result.ok).toBe(true);
				expect(runner.calls.map((call) => call.command)).toEqual(
					actor === linked ? [input.command] : [],
				);
				expect(restored?.calls[0]?.speakerOnly).toBe(true);
			} finally {
				await confirmations.save(channel, undefined);
				await confirmations.close();
			}
		});
	}
});
