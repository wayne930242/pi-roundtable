import { expect, test } from "bun:test";
import type { ManagedCard } from "../plugin-api/managed-approvals.ts";
import { ApprovalOperationStore } from "../runtime/approval-operation-store.ts";
import { canonicalJson } from "../runtime/extensions/held-calls.ts";
import { managedSource } from "../runtime/managed-record.ts";
import { describeDb } from "../testing/database.ts";
import { ada, press, required, sam, stop } from "../testing/managed-fixture.ts";
import { taskApprovalFixture } from "../testing/task-approval-fixture.ts";

describeDb("task approval receipts after an edit", () => {
	const boot = taskApprovalFixture();
	type Host = Awaited<ReturnType<typeof boot>>;
	async function views(h: Host, card: ManagedCard) {
		return {
			read: await h.api.read(ada, card.ref),
			locator: await h.ledger.approval?.(ada, card),
		};
	}
	const hidden = { read: undefined, locator: undefined };

	test("forget before edit keeps its receipt; edit before forget hides only the retired card in the same conversation", async () => {
		const h = await boot(false);
		const { issue, handle, id, revoke, history } = await h.prepare();
		const prior = await issue();
		await required(h.runtime.managedApprovals).forget(handle.channel);
		const receipt = await views(h, prior);
		expect(receipt.read?.phase).toBe("stale");
		expect(receipt.read?.target).toBeUndefined();
		expect(receipt.locator).toMatchObject({
			conversationId: id,
			card: receipt.read,
		});
		const pending = await issue();
		expect(pending.ref).not.toBe(prior.ref);
		expect((await views(h, pending)).locator?.conversationId).toBe(id);
		expect(await views(h, prior)).toEqual(receipt);
		const bindings =
			() => h.serviceSql`SELECT ref, generation, binding FROM approval_operations
			WHERE scope_id=${handle.channel} ORDER BY ref`;
		const original = await bindings();
		expect(original).toHaveLength(2);
		const transcript = await history();
		const counts = () => [h.state.models, h.state.judgments, h.turns.length];
		const before = counts();
		await revoke("revision");
		expect(await views(h, pending)).toEqual(hidden);
		await required(h.runtime.managedApprovals).forget(handle.channel);
		for (const card of [prior, pending]) {
			expect(await h.api.read(sam, card.ref)).toBeUndefined();
			expect(await h.ledger.approval?.(sam, card)).toBeUndefined();
			expect(await h.api.decide(ada, press(card))).toBeUndefined();
			expect(await h.api.decide(ada, press(card, "decline"))).toBeUndefined();
			expect(await h.api.control(ada, card)).toBeUndefined();
			expect(await h.api.stop(ada, stop(card))).toBeUndefined();
			expect(await h.api.reissue(ada, card)).toBeUndefined();
		}
		expect(await h.list()).toEqual([]);
		expect(await views(h, pending)).toEqual(hidden);
		expect(await views(h, prior)).toEqual(receipt);
		h.state.allowed = false;
		expect(await views(h, prior)).toEqual(hidden);
		h.state.allowed = true;
		expect(await history()).toEqual(transcript);
		expect(await bindings()).toEqual(original);
		expect(
			await h.sql`SELECT 1 FROM ledger_approval_receipts WHERE conversation_id=${id}`,
		).toHaveLength(0);
		const next = await boot(false, true, h.team);
		expect(await views(next, prior)).toEqual(receipt);
		expect(await views(next, pending)).toEqual(hidden);
		expect(next.turns).toHaveLength(0);
		expect(counts()).toEqual(before);
		expect(h.effects).toHaveLength(0);
		expect(h.state.declines).toBe(0);
	});

	for (const cause of [
		"archive",
		"complete",
		"close",
		"replacement",
	] as const) {
		for (const end of ["forget", "expire"]) {
			test(`${cause} already revoked the card before an edit; ${end} still has a receipt`, async () => {
				const h = await boot();
				const { issue, handle, task, revoke } = await h.prepare();
				const card = await issue();
				let current = task;
				if (cause === "close") await revoke("close");
				else if (cause === "replacement") {
					await h.sql`UPDATE agents SET created_at=created_at+interval '1 microsecond'
						WHERE guild_id=${h.team} AND name=${task.assignee}`;
				} else {
					const closed = await h.book.change(task, { kind: cause });
					current = await h.book.change(closed, { kind: "reopen" });
				}
				expect(await views(h, card)).toEqual(hidden);
				expect(await h.api.decide(ada, press(card))).toBeUndefined();
				await h.book.change(current, {
					kind: "edit",
					title: "revised",
					description: "",
				});
				const store = new ApprovalOperationStore(managedSource);
				const op = required(await store.locate(h.sql, card.ref));
				if (end === "forget") {
					await required(h.runtime.managedApprovals).forget(handle.channel);
				} else {
					// Move only this fixture's deadline past the database clock.
					const binding = op.binding;
					binding.heldAt -= 86_400_001;
					binding.expiresAt -= 86_400_001;
					await h.sql`UPDATE approval_operations SET binding=${canonicalJson(binding)},
						expires_at=${new Date(binding.expiresAt)} WHERE ref=${card.ref}`;
					await h.sql.begin((tx) => store.read(tx, op.key));
				}
				const receipt = await views(h, card);
				expect(op.phase).toBe("open");
				expect(receipt.read?.phase).toBe(
					end === "forget" ? "stale" : "expired",
				);
				expect(receipt.locator?.card).toEqual(receipt.read);
				expect(receipt.read?.target).toBeUndefined();
				expect(h.effects).toHaveLength(0);
				expect(h.state.declines).toBe(0);
			});
		}
	}

	test("an invalidation that wins during the edit check keeps its own cause", async () => {
		const h = await boot(false);
		const { issue, handle, revoke } = await h.prepare();
		const card = await issue();
		const store = new ApprovalOperationStore(managedSource);
		await expect(h.sql`UPDATE approval_operations SET retired_by_task_edit=true
			WHERE ref=${card.ref}`).rejects.toMatchObject({ errno: "23514" });
		await h.sql.begin((tx) =>
			store.retirePendingByTaskEdit(tx, [handle.channel], async () => {
				await required(h.runtime.managedApprovals).forget(handle.channel);
				return true;
			}),
		);
		await revoke("revision");
		const receipt = await views(h, card);
		expect(receipt.read?.phase).toBe("stale");
		expect(receipt.locator?.card).toEqual(receipt.read);
	});

	test("an uncertain dispatch keeps its receipt and cannot be retried", async () => {
		const h = await boot(false);
		const { issue, revoke } = await h.prepare();
		const card = await issue();
		// Leave a committed claim without an executor, as after a crash.
		const store = new ApprovalOperationStore(managedSource);
		const op = required(await store.locate(h.sql, card.ref));
		const decision = await h.sql.begin((tx) =>
			store.decide(
				tx,
				op.key,
				{
					choice: "approve",
					requestId: crypto.randomUUID(),
					actor: { identity: ada.identity, principalId: ada.principalId },
				},
				async () => true,
			),
		);
		expect(
			await store.claim(
				required(decision?.ticket),
				(work) => h.sql.begin(work),
				async () => true,
			),
		).toBe(true);
		const receipt = await views(h, card);
		expect(receipt.read?.phase).toBe("unknown");
		expect(receipt.read?.decision?.choice).toBe("approve");
		expect(receipt.locator?.card).toEqual(receipt.read);
		await revoke("revision");
		expect(await views(h, card)).toEqual(receipt);
		expect(await h.api.control(ada, card)).toBeUndefined();
		expect(await h.api.reissue(ada, card)).toBeUndefined();
		expect(h.effects).toHaveLength(0);
		expect(h.state.declines).toBe(0);
	});

	test("an existing withdrawal remains readable without a decision", async () => {
		const h = await boot(false);
		const { issue, revoke } = await h.prepare();
		const card = await issue();
		h.state.withdraw.abort();
		expect(await h.wait(card, ["withdrawn"])).toBe("withdrawn");
		const receipt = await views(h, card);
		expect(receipt.read?.phase).toBe("withdrawn");
		expect(receipt.locator?.card).toEqual(receipt.read);
		await revoke("revision");
		expect(await views(h, card)).toEqual(receipt);
		expect(h.effects).toHaveLength(0);
		expect(h.state.declines).toBe(0);
	});

	test("a fresh start removes the original history; a later edit cannot restore the receipt", async () => {
		const h = await boot(false);
		const { issue, handle, revoke } = await h.prepare();
		const card = await issue();
		await h.runtime.startFresh(handle.channel);
		expect(await views(h, card)).toEqual(hidden);
		await revoke("revision");
		expect(await views(h, card)).toEqual(hidden);
		expect(await h.list()).toEqual([]);
		expect(h.effects).toHaveLength(0);
		expect(h.state.declines).toBe(0);
	});
});
