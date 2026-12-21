import { expect, test } from "bun:test";
import type { SQL, TransactionSQL } from "bun";
import type { ManagedCard } from "../plugin-api/managed-approvals.ts";
import { canonicalJson } from "../runtime/extensions/held-calls.ts";
import { describeDb } from "../testing/database.ts";
import { ada, press, required, sam, stop } from "../testing/managed-fixture.ts";
import { taskApprovalFixture } from "../testing/task-approval-fixture.ts";

const edit = { kind: "edit", title: "", description: "revised" } as const;
async function row(sql: SQL | TransactionSQL, card: ManagedCard) {
	const [record] =
		await sql`SELECT phase, decision, stop, dispatched, binding, retired_by_task_edit
		FROM approval_operations WHERE ref=${card.ref} AND generation=${card.generation}`;
	return record;
}

describeDb("task edits retire only proven pending approvals", () => {
	const boot = taskApprovalFixture();
	for (const mode of ["handoff", "direct"]) {
		for (const speakerOnly of [true, false]) {
			test(`${mode} after revision, speakerOnly=${speakerOnly}`, async () => {
				const h = await boot(false);
				h.state.speakerOnly = speakerOnly;
				const { issue, handle, revoke, history } = await h.prepare();
				const prior = await issue();
				await revoke("revision");
				const retired = await row(h.sql, prior);
				h.script();
				const result =
					mode === "handoff"
						? await handle.handoff("continue after the edit")
						: await handle.run("redo it");
				expect(result.ok).toBe(true);
				const cards = await h.list();
				expect({ phase: retired.phase, cards: cards.length }).toEqual({
					phase: "stale",
					cards: 1,
				});
				expect(retired).toMatchObject({
					decision: null,
					retired_by_task_edit: true,
					stop: null,
					dispatched: false,
				});
				const fresh = required(cards[0]);
				expect(fresh.ref).not.toBe(prior.ref);
				expect(fresh.generation).not.toBe(prior.generation);
				expect(fresh.target).not.toBe(prior.target);
				const transcript = await history();
				expect((await h.ledger.approval?.(ada, fresh))?.turnId).toBe(
					transcript[2]?.turnId,
				);
				const counts = () => [
					h.state.models,
					h.state.judgments,
					h.turns.length,
				];
				const before = counts();
				expect(await h.api.read(ada, prior.ref)).toBeUndefined();
				expect(await h.api.decide(ada, press(prior))).toBeUndefined();
				expect(
					await h.api.decide(ada, press(prior, "decline")),
				).toBeUndefined();
				expect(await h.api.stop(ada, stop(prior))).toBeUndefined();
				expect(await h.api.reissue(ada, prior)).toBeUndefined();
				expect(await h.api.decide(sam, press(fresh))).toBeUndefined();
				h.state.canDecide = false;
				expect(await h.api.decide(ada, press(fresh))).toBeUndefined();
				h.state.canDecide = true;
				expect(await h.list()).toEqual([fresh]);
				expect(h.effects).toHaveLength(0);
				await h.api.decide(ada, press(fresh));
				expect(await h.wait(fresh, ["succeeded"])).toBe("succeeded");
				expect(h.effects).toHaveLength(1);
				expect(h.effects[0]).toMatchObject({
					items: ["a", "b"],
					turn: { approvedBy: { principalId: ada.principalId } },
				});
				expect(h.state.declines).toBe(0);
				expect(counts()).toEqual(before);
				expect(await history()).toEqual(transcript);
			});
		}
	}

	for (const commit of [false, true]) {
		test(`a decision racing an edit waits for its outcome: commit=${commit}`, async () => {
			const h = await boot();
			const { task, issue } = await h.prepare();
			const prior = await issue();
			const reached = Promise.withResolvers<Awaited<ReturnType<typeof row>>>();
			const deciding = Promise.withResolvers<void>();
			h.state.check = async (event) => {
				if (event.kind === "decide") deciding.resolve();
			};
			const change = h.book.change(task, edit, {
				async lock(tx) {
					reached.resolve(await row(tx, prior));
					await deciding.promise;
					return true;
				},
				veto: () => !commit,
			});
			const inside = await reached.promise;
			const outside = await row(h.serviceSql, prior);
			const decision = h.api.decide(ada, press(prior));
			if (commit) await change;
			else await expect(change).rejects.toThrow();
			await decision;
			expect(outside).toMatchObject({
				phase: "open",
				retired_by_task_edit: false,
			});
			const expected = commit ? "stale" : "succeeded";
			if (!commit) await h.wait(prior, [expected]);
			expect(inside).toMatchObject({
				phase: "stale",
				retired_by_task_edit: true,
			});
			expect(await row(h.sql, prior)).toMatchObject({
				phase: expected,
				retired_by_task_edit: commit,
			});
			expect(h.effects).toHaveLength(commit ? 0 : 1);
			expect(h.state.declines).toBe(0);
		});
	}

	test("the edit survives a host restart; the same handoff needs a fresh approval", async () => {
		const h = await boot(false);
		const { task, issue, id } = await h.prepare();
		const prior = await issue();
		await h.book.change(task, edit);
		const next = await boot(false, true, h.team);
		const handle = await next.resume(id);
		next.script();
		expect((await handle.handoff("continue")).ok).toBe(true);
		expect((await row(next.sql, prior)).phase).toBe("stale");
		expect(await next.api.decide(ada, press(prior))).toBeUndefined();
		const fresh = required((await next.list())[0]);
		expect(fresh.ref).not.toBe(prior.ref);
		expect(next.effects).toHaveLength(0);
		await next.api.decide(ada, press(fresh));
		expect(await next.wait(fresh, ["succeeded"])).toBe("succeeded");
		expect(next.effects).toHaveLength(1);
	});

	test("a committed edit from a host without the producer is proved at the next admission", async () => {
		const h = await boot(false);
		const { task, issue, id, handle: original } = await h.prepare();
		const forgotten = await issue();
		await required(h.runtime.managedApprovals).forget(original.channel);
		const receipt = required(await h.ledger.approval?.(ada, forgotten));
		const prior = await issue();
		const offline = await boot(false, false, h.team);
		await offline.book.change(task, edit);
		expect(await row(offline.sql, prior)).toMatchObject({
			phase: "open",
			retired_by_task_edit: false,
		});
		const next = await boot(false, true, h.team);
		const handle = await next.resume(id);
		next.script();
		expect((await handle.handoff("continue")).ok).toBe(true);
		expect(await row(next.sql, prior)).toMatchObject({
			phase: "stale",
			retired_by_task_edit: true,
		});
		expect(await next.api.read(ada, prior.ref)).toBeUndefined();
		expect(await next.ledger.approval?.(ada, prior)).toBeUndefined();
		expect(await next.api.read(ada, forgotten.ref)).toEqual(receipt.card);
		expect(await next.ledger.approval?.(ada, forgotten)).toEqual(receipt);
		expect(await next.list()).toHaveLength(1);
		expect(next.effects).toHaveLength(0);
	});

	test("progress, sibling links and temporary denial keep the hold; an edit spares other tasks", async () => {
		const h = await boot(false);
		const { task, issue, handle } = await h.prepare();
		const other = await h.prepare();
		const prior = await issue();
		const reported = await h.book.change(task, {
			kind: "progress",
			text: "report",
		});
		const linked = await h.book.change(reported, { kind: "newSession" });
		h.state.allowed = false;
		expect(await h.list()).toEqual([]);
		h.script();
		expect((await handle.handoff("continue")).ok).toBe(true);
		h.state.allowed = true;
		expect(await h.list()).toEqual([prior]);
		h.script();
		expect((await other.handle.handoff("separate")).ok).toBe(true);
		const independent = required(
			(await h.list()).find((card) => card.ref !== prior.ref),
		);
		await h.book.change(linked, edit);
		expect((await row(h.sql, prior)).phase).toBe("stale");
		expect(await h.list()).toEqual([independent]);
		expect(h.effects).toHaveLength(0);
	});

	test("a title edit retires pending siblings but leaves explicit receipts, deadlines and the queue alone", async () => {
		const h = await boot(false);
		const { task, issue, handle } = await h.prepare();
		await issue(5);
		const [pending, queued, expired, declined, stopped] = await h.list();
		const answer = required(queued),
			late = required(expired);
		await h.api.decide(ada, press(required(declined), "decline"));
		await h.api.stop(ada, stop(required(stopped)));
		const binding = JSON.parse((await row(h.sql, late)).binding);
		binding.heldAt -= 86_400_001;
		binding.expiresAt -= 86_400_001;
		await h.sql`UPDATE approval_operations SET binding=${canonicalJson(binding)}, expires_at=${new Date(binding.expiresAt)} WHERE ref=${late.ref}`;
		const resume = Promise.withResolvers<void>();
		const busy = h.queue.run(handle.channel, () => resume.promise);
		try {
			const decision = press(answer);
			await h.api.decide(ada, decision);
			const deadline = Date.now() + 3000;
			while (
				!(
					await h.sql`SELECT 1 FROM ledger_turn_requests WHERE request_id=${decision.requestId} AND pending`
				).length
			) {
				if (Date.now() > deadline) throw new Error("Not queued");
				await Bun.sleep(10);
			}
			await h.book.change(task, {
				...edit,
				title: "rename",
				description: task.description,
			});
			expect((await row(h.sql, answer)).phase).toBe("queued");
			expect((await h.api.read(ada, required(declined).ref))?.phase).toBe(
				"declined",
			);
			expect((await h.api.read(ada, required(stopped).ref))?.phase).toBe(
				"cancelled",
			);
			expect((await row(h.sql, late)).phase).toBe("open");
		} finally {
			resume.resolve();
			await busy;
		}
		expect(await h.wait(answer, ["stale"])).toBe("stale");
		expect((await row(h.sql, answer)).retired_by_task_edit).toBe(false);
		await expect(h.sql`UPDATE approval_operations SET retired_by_task_edit=true
			WHERE ref=${answer.ref}`).rejects.toMatchObject({ errno: "23514" });
		expect((await h.ledger.approval?.(ada, answer))?.card.phase).toBe("stale");
		expect((await row(h.sql, required(pending))).phase).toBe("stale");
		expect(h.state.declines).toBe(1);
		expect(h.effects).toHaveLength(0);
	});

	for (const mismatch of ["proof", "source"]) {
		test(`an unproven ${mismatch} in the same session still reserves the operation`, async () => {
			const h = await boot(false);
			const { task, issue, handle } = await h.prepare();
			const prior = await issue(2);
			const sibling = required(
				(await h.list()).find((card) => card.ref !== prior.ref),
			);
			const binding = JSON.parse((await row(h.sql, prior)).binding);
			if (mismatch === "proof")
				binding.payload.call.proof = crypto.randomUUID();
			else binding.payload.source = "independent";
			await h.sql`UPDATE approval_operations SET binding=${canonicalJson(binding)} WHERE ref=${prior.ref}`;
			await h.book.change(task, edit);
			h.script();
			expect((await handle.handoff("continue")).ok).toBe(true);
			expect((await row(h.sql, prior)).phase).toBe("open");
			expect((await row(h.sql, sibling)).phase).toBe("stale");
			expect(
				await h.sql`SELECT 1 FROM approval_operations WHERE scope_id=${handle.channel}`,
			).toHaveLength(2);
			expect(h.effects).toHaveLength(0);
		});
	}
});
