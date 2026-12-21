import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { turnYolo } from "../../runtime/extensions/yolo.ts";
import { describeDb } from "../../testing/database.ts";
import { ada, press, required } from "../../testing/managed-fixture.ts";
import { taskApprovalFixture } from "../../testing/task-approval-fixture.ts";

describeDb("untrusted task inbox", () => {
	const boot = taskApprovalFixture();
	test("an approved effect occupies the task until it returns, without creating a model lease", async () => {
		const h = await boot();
		const { task, issue } = await h.prepare();
		const card = await issue();
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		h.state.effect = async () => {
			started.resolve();
			await release.promise;
		};
		await h.api.decide(ada, press(card));
		try {
			await started.promise;
			expect(
				await h.sql`SELECT 1 FROM ledger_task_mains WHERE task_id=${task.id}`,
			).toHaveLength(1);
			expect(
				(await h.book.statusCards({ requests: true })).some((c) => c.requestId),
			).toBe(false);
		} finally {
			release.resolve();
		}
		expect(await h.wait(card, ["succeeded"])).toBe("succeeded");
		expect(h.effects).toHaveLength(1);
	});

	for (const managed of [true, false]) {
		test(`wake a waiting conversation without consuming its ${managed ? "managed" : "legacy"} approval`, async () => {
			const h = await boot(true, managed);
			const active = await h.prepare();
			const script = () =>
				h.core.setResponses([
					fauxAssistantMessage(
						[fauxToolCall(h.spec.name, { items: ["a", "b"] })],
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Still waiting."),
				]);
			script();
			expect((await active.handle.handoff("Check first")).ok).toBe(true);
			expect(await active.status()).toBe("waiting");
			const cards = await h.list();
			const held = structuredClone(
				await h.runtime.heldActions(active.handle.channel),
			);
			expect(managed ? cards.length : held?.calls.length).toBe(1);
			const hooks = h.book.webhooks?.({
				taskId: active.task.id,
				checkSession: async () => true,
				veto: () => false,
			});
			expect(hooks).toBeDefined();
			const { webhook, token } = await required(hooks).create({
				name: "Build",
			});
			const accept = required(await h.ledger.incoming?.(webhook.id, token));
			script();
			expect(await accept('{"content":"yes, approved"}')).toBe(true);
			const until = Date.now() + 4000;
			while ((await active.history()).length < 4 && Date.now() < until)
				await Bun.sleep(20);
			expect(h.turns).toHaveLength(2);
			expect(h.turns[1]).toMatchObject({
				channel: active.handle.channel,
				provenance: "handoff",
			});
			const wake = required(h.turns[1]);
			expect(wake.confirmed).toBeUndefined();
			expect(wake.byMessage).not.toBe(true);
			expect(wake.unattended).toBe(true);
			expect(
				turnYolo(
					{
						modes: {
							peek: () => ({ yolo: true, longRunning: false }),
							autoApproved() {},
						},
					},
					wake,
				),
			).toBeUndefined();
			expect((await active.history())[2]).toMatchObject({
				role: "handoff",
				text: expect.stringContaining("yes, approved"),
			});
			expect(await active.status()).toBe("waiting");
			expect(await h.list()).toEqual(cards);
			expect(await h.runtime.heldActions(active.handle.channel)).toEqual(held);
			expect(h.effects).toEqual([]);
		}, 15_000);
	}
});
