import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Speaker } from "../identity/speakers.ts";
import { describeDb, openTestStore } from "../testing/database.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	MEMBER,
	runnerHost,
	turn,
} from "../testing/fixtures/runner-host.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";
import { PendingConfirmationStore } from "./pending-confirmation-store.ts";

const input = { command: "echo note > /outside.txt" };
const attempt = () => [
	fauxAssistantMessage([fauxToolCall("bash", input)], {
		stopReason: "toolUse",
	}),
	fauxAssistantMessage("done"),
];
const channel = "web:c1";
const linked = { ...MEMBER, id: "another-surface:7" };
const anotherOwner = { ...OWNER_SPEAKER, id: "9", principalId: "p_9" };
const request = (speaker: Speaker, confirmed: boolean) => ({
	...turn(["bash"]),
	speaker,
	confirmed,
	byMessage: true,
});

describeDb("runner confirmations after the host restarts", () => {
	afterEach(disposeRunnerHosts);
	for (const [label, asker, responder, allowed] of [
		["no owner override", MEMBER, OWNER_SPEAKER, false],
		["same principal on another surface", MEMBER, linked, true],
		[
			"an ordinary new owner call stays ordinary",
			OWNER_SPEAKER,
			anotherOwner,
			true,
		],
	] as const) {
		test(label, async () => {
			const confirmations = await openTestStore(PendingConfirmationStore);
			const runner = new FakeRunner();
			const boot = () =>
				runnerHost({
					agentTools: "full",
					runner,
					confirmations,
					steps: attempt(),
				});
			try {
				const first = await boot();
				expect((await first.runTurn(request(asker, false))).ok).toBe(true);
				expect(runner.calls).toEqual([]);
				first.dispose?.();
				const second = await boot();
				const saved = await second.heldActions(channel);
				expect(saved?.principalId).toBe(asker.principalId);
				expect((await second.runTurn(request(responder, true))).ok).toBe(true);
				expect(runner.calls.map((c) => c.op)).toEqual(allowed ? ["exec"] : []);
				expect(saved?.calls[0]).toMatchObject({
					speakerOnly: asker.tier !== "owner",
				});
			} finally {
				await confirmations.save(channel, undefined);
				await confirmations.close();
			}
		});
	}

	for (const [label, principalId, responder, allowed] of [
		["old member hold", MEMBER.principalId, OWNER_SPEAKER, false],
		["old owner hold", OWNER_SPEAKER.principalId, anotherOwner, false],
		["old unidentified hold", undefined, MEMBER, false],
		["old linked principal", MEMBER.principalId, linked, true],
	] as const) {
		test(label, async () => {
			const confirmations = await openTestStore(PendingConfirmationStore);
			const runner = new FakeRunner();
			try {
				await confirmations.save(channel, {
					selectionId: "guest",
					heldAt: new Date(),
					speakerId: MEMBER.id,
					...(principalId && { principalId }),
					calls: [
						{
							tool: "bash",
							input: JSON.stringify(input),
							action: "write",
							holdClasses: ["runner-shell.write", "shell.write"],
						},
					],
				});
				const runtime = await runnerHost({
					agentTools: "full",
					runner,
					confirmations,
					steps: attempt(),
				});
				expect((await runtime.runTurn(request(responder, true))).ok).toBe(true);
				expect(runner.calls.map((c) => c.op)).toEqual(allowed ? ["exec"] : []);
			} finally {
				await confirmations.save(channel, undefined);
				await confirmations.close();
			}
		});
	}
});
