import { afterEach, describe, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { Speaker } from "../identity/speakers.ts";
import type { ApprovalOptions, Prompts } from "../interactions/prompts.ts";
import type { AutoApproval } from "../modes/conversation-modes.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	MEMBER,
	runnerHost,
	turn,
} from "../testing/fixtures/runner-host.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";

afterEach(disposeRunnerHosts);

/**
 * One turn of `speaker` in the guest conversation, whose yolo mode is `yolo`, running `command`
 * through the runner's bash; each card is recorded and approved, as is each approval yolo reports.
 */
async function held(speaker: Speaker, yolo: boolean, command: string) {
	const runner = new FakeRunner();
	const cards: (ApprovalOptions | undefined)[] = [];
	const prompts: Prompts = {
		confirm: async (_title, _message, _signal, _tier, _wait, _d, options) => {
			cards.push(options);
			options?.approvedBy?.({
				principalId: speaker.principalId,
				speakerId: speaker.id,
				name: speaker.name,
			});
			return "approved";
		},
		ask: async () => undefined,
	};
	const approvals: AutoApproval[] = [];
	const runtime = await runnerHost({
		agentTools: "full",
		runner,
		prompts,
		modes: {
			peek: () => ({ yolo, longRunning: false }),
			autoApproved: (entry) => void approvals.push(entry),
		},
		steps: [
			fauxAssistantMessage([fauxToolCall("bash", { command })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Done.")]),
		],
	});
	const result = await runtime.runTurn({
		...turn(["bash"]),
		speaker,
		interactive: true,
	});
	expect(result).toMatchObject({ ok: true, text: "Done." });
	const ran = runner.calls.flatMap((call) =>
		call.op === "exec" ? [call.command] : [],
	);
	return { cards, approvals, ran };
}

describe("yolo mode in a conversation the runner serves", () => {
	test("an owner's write outside the workspace runs without a card, as a host shell write does", async () => {
		const { cards, approvals, ran } = await held(
			OWNER_SPEAKER,
			true,
			"echo hi > /etc/motd",
		);
		expect(cards).toEqual([]);
		expect(approvals.map((entry) => entry.classes)).toEqual([
			["runner-shell.write"],
		]);
		expect(ran).toEqual(["echo hi > /etc/motd"]);
	});

	test("an owner's destructive command is still carded, on a card any owner may answer", async () => {
		const { cards, approvals, ran } = await held(
			OWNER_SPEAKER,
			true,
			"rm -rf /data",
		);
		expect(cards).toHaveLength(1);
		expect(cards[0]?.speakerOnly).toBeFalsy();
		expect(approvals).toEqual([]);
		expect(ran).toEqual(["rm -rf /data"]);
	});

	test("a member's hold is theirs alone, and yolo never answers it", async () => {
		const { cards, approvals } = await held(
			MEMBER,
			true,
			"echo hi > /etc/motd",
		);
		expect(cards).toHaveLength(1);
		expect(cards[0]?.speakerOnly).toBe(true);
		expect(approvals).toEqual([]);
	});

	test("with yolo off an owner's write waits on a card any owner may answer, as before", async () => {
		const { cards, approvals } = await held(
			OWNER_SPEAKER,
			false,
			"echo hi > /etc/motd",
		);
		expect(cards).toHaveLength(1);
		expect(cards[0]?.speakerOnly).toBeFalsy();
		expect(approvals).toEqual([]);
	});
});
