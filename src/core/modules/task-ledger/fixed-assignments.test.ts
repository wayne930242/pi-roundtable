import { expect, test } from "bun:test";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";
import type { LedgerTask } from "./ledger.ts";

function boot(team = crypto.randomUUID(), fixedEntry = true) {
	return draftHost(team, {
		campaigns: true,
		extraAgents: [
			{
				name: "scribe",
				displayName: "Editor",
				prompt: "Edit manuscripts.",
				fixedEntry,
			},
		],
	});
}

const invalid = { code: "invalid" };

describeDb("fixed entries on a mixed host", () => {
	test("no new assignments, including alternate task, todo and standing writes", async () => {
		const h = await boot();
		try {
			const task = await h.book.create({ assignee: "scout" });
			const request = await h.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			});
			if (!request) throw new Error("missing request");
			for (const assignee of ["guide", "scribe"]) {
				await expect(h.book.create({ assignee })).rejects.toMatchObject(
					invalid,
				);
				await expect(
					h.book.change(task, { kind: "assign", agent: assignee }),
				).rejects.toMatchObject(invalid);
				await expect(
					h.book.confirmStanding?.({
						id: request.id,
						version: request.version,
						taskId: task.id,
						taskVersion: task.version,
						source: null,
						document: "Weekly",
						assignee,
						schedules: [{ kind: "weekly", weekdays: ["mon"], time: "10:00" }],
					}),
				).rejects.toMatchObject(invalid);
			}
			expect(await h.book.standingRequest?.(request.id)).toMatchObject({
				status: "pending",
			});
			const linked = await h.book.change(task, { kind: "newSession" });
			const conversationId = linked.sessions[0]?.conversationId;
			if (!conversationId) throw new Error("missing session");
			expect((await (await h.open(conversationId)).run("Start")).ok).toBe(true);
			const todo = await h.book.createTodo?.({
				conversationId,
				title: "Item",
				assignee: "scout",
			});
			if (!todo) throw new Error("missing todo");
			for (const assignee of ["guide", "scribe"]) {
				await expect(
					h.book.createTodo?.({ conversationId, title: "Item", assignee }),
				).rejects.toMatchObject(invalid);
				await expect(h.book.assignTodo?.(todo, assignee)).rejects.toMatchObject(
					invalid,
				);
			}
		} finally {
			await h.stop();
		}
	});

	test("the coordinator cannot suggest a fixed entry in a standing review", async () => {
		const h = await boot();
		try {
			const home = agentRoomKey("app", "guide");
			const context = h.host.sessionContext({
				session: home,
				home,
				name: "guide",
			});
			context.speaker = () => h.speaker;
			context.byMessage = () => true;
			const name = "task_standing_review";
			const extension = h.host.context
				.sessions()
				.plan.tools.find((t) => t.name === `tool:${name}`);
			const review = toolNamed(
				await registeredTools(extension?.snapshot().factory(context)),
				name,
			);
			const task = await h.book.create();
			const request = await h.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			});
			if (!request) throw new Error("missing request");
			const propose = (assignee: string) =>
				review.execute("review", {
					action: "review",
					taskId: task.id,
					taskVersion: task.version,
					id: request.id,
					version: request.version,
					document: "Check reports",
					duplicateCheck: "No duplicate",
					assignee,
				});
			for (const name of ["guide", "scribe"])
				expect((await propose(name)).isError).toBe(true);
			expect((await propose("scout")).isError).not.toBe(true);
		} finally {
			await h.stop();
		}
	});

	test("opt-in does not rewrite or revoke an existing assignment or its history", async () => {
		const team = crypto.randomUUID();
		const legacy = await boot(team, false);
		let linked: LedgerTask;
		try {
			linked = await legacy.book.change(
				await legacy.book.create({ assignee: "scribe" }),
				{ kind: "newSession" },
			);
		} finally {
			await legacy.stop();
		}
		const mixed = await boot(team);
		try {
			expect(await mixed.book.get(linked.id)).toEqual(linked);
			const link = linked.sessions[0];
			if (!link) throw new Error("missing session");
			expect(await mixed.book.resolveSession(link.conversationId)).toEqual(
				link,
			);
			await expect(
				mixed.book.change(linked, { kind: "assign", agent: "scribe" }),
			).rejects.toMatchObject(invalid);
			expect(
				await mixed.book.change(linked, { kind: "newSession" }),
			).toMatchObject({ assignee: "scribe" });
			let checked = false;
			mixed.runtime.during = async ({ agent, channel, speaker }) => {
				const worker = mixed.ledger.forTurn({ agent, channel, speaker });
				await expect(
					worker.createTodo?.({
						conversationId: link.conversationId,
						title: "Self",
						assignee: "scribe",
					}),
				).rejects.toMatchObject(invalid);
				checked = true;
			};
			expect(
				(await (await mixed.open(link.conversationId)).run("Continue")).ok,
			).toBe(true);
			expect(checked).toBe(true);
		} finally {
			await mixed.stop();
		}
	});
});
