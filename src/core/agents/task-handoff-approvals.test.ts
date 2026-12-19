import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { bindTaskHistory, taskHistoryWriter } from "../domain/task-history.ts";
import type { ManagedCard } from "../plugin-api/managed-approvals.ts";
import { describeDb } from "../testing/database.ts";
import { ada, press, required, sam, stop } from "../testing/managed-fixture.ts";
import { taskApprovalFixture } from "../testing/task-approval-fixture.ts";

type Host = Awaited<ReturnType<ReturnType<typeof taskApprovalFixture>>>;
type Task = Awaited<ReturnType<Host["prepare"]>>;
const first = ["a", "b"],
	other = ["b", "a"];

async function handoff(h: Host, task: Task, items: string[]) {
	h.core.setResponses([
		fauxAssistantMessage([fauxToolCall(h.spec.name, { items })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Waiting."),
	]);
	expect(await task.handle.handoff("Synthetic transfer")).toMatchObject({
		ok: true,
	});
	const turn = required(h.turns.at(-1));
	expect(turn.provenance).toBe("handoff");
	expect(turn.agent?.task?.conversationId).toBe(task.id);
	expect(turn.confirmed).not.toBe(true);
	expect(turn.interactive).not.toBe(true);
	return turn;
}

function effects(h: Host) {
	return h.effects.map(({ items, turn }) => ({
		items,
		by: turn.approvedBy?.principalId ?? null,
	}));
}

async function rows(h: Host, { handle }: Task) {
	return h.sql`SELECT ref, generation, phase, expires_at FROM approval_operations
		WHERE scope_id=${handle.channel} ORDER BY ref`;
}

describeDb("a task handoff owns only its new calls", () => {
	const boot = taskApprovalFixture();
	for (const scenario of [
		"off-other",
		"legacy-same",
		"legacy-unheld-same",
		"legacy-other",
		"legacy-other-decline",
		"legacy-no-target",
		"published-same",
		"published-other",
		"published-other-decline",
		"published-ordinary-same",
		"legacy-ordinary-same",
	]) {
		test(scenario, async () => {
			const off = scenario === "off-other";
			const published = scenario.startsWith("published");
			const h = await boot(false, !off);
			h.state.speakerOnly = !scenario.includes("ordinary");
			const visible: number[] = [];
			const write = required(taskHistoryWriter(h.book));
			bindTaskHistory(h.book, async (input) => {
				const commit = await write(input);
				return async (...args) => {
					visible.push((await h.list()).length);
					await commit(...args);
					visible.push((await h.list()).length);
				};
			});
			const task = await h.prepare();
			// Only the seed turn models a host from before task approval producers.
			const original = h.runtime.runTurn;
			if (!off && !published)
				h.runtime.runTurn = (turn) =>
					original({ ...turn, approvalOrigin: undefined });
			try {
				await handoff(h, task, first);
			} finally {
				h.runtime.runTurn = original;
			}
			const held = () => h.runtime.heldActions(task.handle.channel);
			const legacy = structuredClone(await held());
			const before = await h.list();
			const prior = before[0];
			expect(before).toHaveLength(Number(published));
			if (published) expect(legacy).toBeUndefined();
			else {
				expect(legacy?.calls).toHaveLength(1);
				expect(JSON.parse(required(legacy?.calls[0]?.input))).toEqual({
					items: first,
				});
				expect(legacy?.principalId).toBe(ada.principalId);
			}
			expect(h.effects).toHaveLength(0);
			if (scenario === "legacy-no-target") h.state.bound = false;
			if (scenario === "legacy-unheld-same") h.state.held = false;
			const turn = await handoff(
				h,
				task,
				scenario.endsWith("-same") ? first : other,
			);
			expect(!!turn.approvalOrigin).toBe(!off);
			expect(visible).toEqual([0, 0, before.length, before.length]);
			const transcript = await task.history();
			expect(transcript).toHaveLength(4);
			expect(await task.status()).toBe("waiting");
			expect(h.effects).toHaveLength(0);
			const fresh = (await h.list()).filter((card) => card.ref !== prior?.ref);
			const independent = !off && scenario.includes("-other");
			expect(fresh).toHaveLength(Number(independent));
			expect(await rows(h, task)).toHaveLength(
				before.length + Number(independent),
			);
			if (independent) {
				const card = required(fresh[0]);
				expect(card).toMatchObject({ source: "task", phase: "open" });
				expect(await h.ledger.approval?.(ada, card)).toMatchObject({
					conversationId: task.id,
					turnId: transcript[2]?.turnId,
				});
				expect(await h.api.decide(sam, press(card))).toBeUndefined();
				const decline = scenario.endsWith("-decline");
				const decision = press(card, decline ? "decline" : "approve");
				await Promise.all([
					h.api.decide(ada, decision),
					h.api.decide(ada, decision),
				]);
				const phase = decline ? "declined" : "succeeded";
				expect(await h.wait(card, [phase])).toBe(phase);
				expect((await h.ledger.approval?.(ada, card))?.card.phase).toBe(phase);
				expect(effects(h)).toEqual(
					decline ? [] : [{ items: other, by: ada.principalId }],
				);
			}
			expect(await task.status()).toBe("waiting");
			expect(await held()).toEqual(legacy);
			if (prior) expect(await h.api.read(ada, prior.ref)).toEqual(prior);
			expect(await task.history()).toEqual(transcript);
			expect(h.turns).toHaveLength(2);
		});
	}
	for (const mode of ["same", "other", "declined", "expired", "ordinary"]) {
		test(`temporarily unheld: ${mode}`, async () => {
			const h = await boot(false);
			h.state.speakerOnly = mode !== "ordinary";
			const task = await h.prepare();
			const original = await task.issue();
			if (mode === "declined")
				expect(
					(await h.api.decide(ada, press(original, "decline")))?.phase,
				).toBe("declined");
			if (mode === "expired") {
				// Move the real operation's whole interval before both clocks.
				const [row] =
					await h.sql`SELECT binding FROM approval_operations WHERE ref=${original.ref}`;
				const binding = JSON.parse(row.binding);
				binding.heldAt -= 86_400_001;
				binding.expiresAt -= 86_400_001;
				await h.sql`UPDATE approval_operations SET binding=${JSON.stringify(binding)}, expires_at=${new Date(binding.expiresAt)} WHERE ref=${original.ref}`;
			}
			const prior = required(await h.api.read(ada, original.ref));
			const ended = mode === "declined" || mode === "expired";
			expect(prior.phase).toBe(ended ? mode : "open");
			const before = await rows(h, task);
			h.state.held = false;
			expect(await h.list()).toEqual([]);
			if (!ended) expect(await h.api.read(ada, prior.ref)).toBeUndefined();
			const items = mode === "other" ? other : first;
			expect((await handoff(h, task, items)).approvalOrigin).toBeDefined();
			expect(await rows(h, task)).toEqual(before);
			expect(await task.status()).toBe(ended ? "idle" : "waiting");
			const automatic = ended || mode === "other" ? [{ items, by: null }] : [];
			expect(effects(h)).toEqual(automatic);
			h.state.held = true;
			expect(await h.api.read(ada, prior.ref)).toEqual(prior);
			expect(await h.list()).toEqual(ended ? [] : [prior]);
			if (!ended) {
				await h.api.decide(ada, press(prior));
				expect(await h.wait(prior, ["succeeded"])).toBe("succeeded");
				expect(effects(h)).toEqual([
					...automatic,
					{ items: first, by: ada.principalId },
				]);
			}
			expect(h.turns).toHaveLength(2);
			expect(await task.history()).toHaveLength(4);
		});
	}
	test("a previously unheld call checks for a new card again at tool entry", async () => {
		const h = await boot(false);
		const task = await h.prepare();
		const prior = await task.issue();
		expect((await h.api.stop(ada, stop(prior)))?.phase).toBe("cancelled");
		h.state.held = false;
		let fresh: ManagedCard | undefined;
		h.state.before = async () => {
			h.state.held = true;
			try {
				fresh = await h.api.reissue(ada, prior);
			} finally {
				h.state.held = false;
			}
		};
		await handoff(h, task, first);
		const reissued = required(fresh);
		expect(reissued.phase).toBe("open");
		expect(h.effects).toHaveLength(0);
		h.state.held = true;
		expect(await h.list()).toEqual([reissued]);
	});
	test("a competing reissue after the history commit wins over staged publication", async () => {
		const h = await boot(false);
		const write = required(taskHistoryWriter(h.book));
		let prior: ManagedCard | undefined, fresh: ManagedCard | undefined;
		bindTaskHistory(h.book, async (input) => {
			const commit = await write(input);
			return async (...args) => {
				await commit(...args);
				if (prior) fresh = await h.api.reissue(ada, prior);
			};
		});
		const task = await h.prepare();
		prior = await task.issue();
		expect((await h.api.stop(ada, stop(prior)))?.phase).toBe("cancelled");
		await handoff(h, task, first);
		const reissued = required(fresh);
		expect(reissued.phase).toBe("open");
		expect(await h.list()).toEqual([reissued]);
		expect(await rows(h, task)).toHaveLength(2);
		expect(h.effects).toHaveLength(0);
	});
});
