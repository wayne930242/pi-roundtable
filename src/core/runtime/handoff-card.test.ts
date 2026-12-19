import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { CARD_PREFIX, OwnerCards } from "../discord/owner-cards.ts";
import {
	fakeChannel,
	json,
	OWNER,
	press,
} from "../discord/owner-cards-fixture.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { taskChannel } from "../domain/task-channel.ts";
import { promptScope } from "../interactions/prompts.ts";
import { silentLogger } from "../kernel/log.ts";
import { describeDb, openTestStore } from "../testing/database.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	runnerHost,
} from "../testing/fixtures/runner-host.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";
import { PendingConfirmationStore } from "./pending-confirmation-store.ts";

const old = "echo original > /outside.txt";
const other = "echo different > /outside.txt";
const denied = "echo refused > /outside.txt";
const attempt = (command: string) => [
	fauxAssistantMessage([fauxToolCall("bash", { command })], {
		stopReason: "toolUse",
	}),
	fauxAssistantMessage("done"),
];

describeDb("independent handoff cards", () => {
	afterEach(disposeRunnerHosts);

	test("a Pi task turn runs only the command approved on its own card, then restores only the old request", async () => {
		const confirmations = await openTestStore(PendingConfirmationStore);
		const conversationId = crypto.randomUUID();
		const session = taskChannel(conversationId);
		const speaker = { ...OWNER_SPEAKER, id: OWNER, principalId: OWNER };
		const request: TurnRequest = {
			channel: session,
			agent: {
				name: "infra",
				home: session,
				session,
				task: { taskId: "work-1", conversationId },
			},
			text: "write",
			speaker,
			selection: { id: "agent", tools: ["bash"], groups: [] },
		};
		const handoff: TurnRequest = {
			...request,
			provenance: "handoff",
			interactive: true,
			// Copied human flags do not answer the earlier request.
			confirmed: true,
			byMessage: true,
			text: "yes",
		};
		const runner = new FakeRunner();
		const commands = () => runner.calls.map((call) => call.command);
		const fake = fakeChannel();
		const channel = await fake.channel();
		const ids: string[] = [];
		const cards = new OwnerCards({
			ownerId: OWNER,
			logger: silentLogger(),
			channel: async () => ({
				async send(payload) {
					const message = await channel.send(payload);
					const id = fake.cardId();
					ids.push(id);
					const action = json(payload).includes("different") ? "yes" : "no";
					const button = press("button", `${CARD_PREFIX}${id}:${action}`);
					await cards.handle(button.interaction);
					return message;
				},
			}),
		});
		const prompts = cards.prompts("discord:555", promptScope(speaker));
		if (!prompts) throw new Error("missing card surface");
		try {
			const runtime = await runnerHost({
				agentTools: "full",
				runner,
				confirmations,
				prompts,
				steps: [
					...attempt(old),
					...attempt(old),
					...attempt(other),
					...attempt(denied),
					...attempt(denied),
				],
			});
			expect((await runtime.runTurn(request)).ok).toBe(true);
			const before = await confirmations.load(session);
			expect(before?.calls).toHaveLength(1);
			expect(before?.calls[0]?.input).toContain("original");
			for (const interactive of [true, true, true, false]) {
				expect((await runtime.runTurn({ ...handoff, interactive })).ok).toBe(
					true,
				);
				expect(await confirmations.load(session)).toEqual(before);
			}
			expect(commands()).toEqual([other]);
			expect(ids).toHaveLength(2);
			expect(new Set(ids).size).toBe(2);
			expect(json(fake.sent[0])).toContain("different");
			expect(json(fake.sent[1])).toContain("refused");
			for (const card of fake.sent)
				expect(json(card)).not.toContain("original");
			const stale = press("button", `${CARD_PREFIX}${ids[1]}:yes`);
			await cards.handle(stale.interaction);
			expect(stale.notices).toHaveLength(1);
			runtime.dispose?.();
			const restored = await runnerHost({
				agentTools: "full",
				runner,
				confirmations,
				steps: attempt(old),
			});
			expect(await restored.heldActions(session)).toEqual(before);
			expect(
				(
					await restored.runTurn({
						...request,
						confirmed: true,
						byMessage: true,
					})
				).ok,
			).toBe(true);
			expect(commands()).toEqual([other, old]);
			expect(await confirmations.load(session)).toBeUndefined();
		} finally {
			await confirmations.save(session, undefined);
			await confirmations.close();
		}
	});
});
