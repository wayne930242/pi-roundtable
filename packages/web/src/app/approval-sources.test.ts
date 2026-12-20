import { expect, test } from "bun:test";
import { IDENTITY, TASK_LEDGER, taskLedger } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { ADA_DISCORD } from "../testing/app-host.ts";
import { decision, login } from "../testing/approval-http.ts";
import { dm, privateSchedule } from "../testing/approval-private.ts";
import { managedWeb, need, toolName } from "../testing/managed-web.ts";

describeDb("registered private and ledger approvals", () => {
	test("one proved DM firing, no room or duplicate post, Web and original Discord button compete", async () => {
		const fixture = privateSchedule();
		const h = await managedWeb(true, fixture.extras);
		try {
			const { schedule, schedules } = await h.fire(dm, true);
			expect(await schedules.get(schedule.id)).toBeUndefined();
			const card = need((await h.client.list())?.[0]);
			const http = login(h);
			const list = await http();
			expect(list).toMatchObject({
				cards: [
					{ ref: card.ref, origin: { kind: "personal", scheduled: true } },
				],
				native: [],
			});
			expect(JSON.stringify(list)).not.toContain(dm);
			expect(JSON.stringify(list)).not.toContain('"room"');
			await login(h, "owner2")(`/${card.ref}`, undefined, 404);
			fixture.state.linked = false;
			await http(`/${card.ref}`, undefined, 404);
			await http(`/${card.ref}/decision`, decision(card), 404);
			fixture.state.linked = true;
			const counts = [h.state.models, h.state.turns];
			await Promise.all([
				fixture.press(),
				http(`/${card.ref}/decision`, decision(card, "decline")),
			]);
			await h.context.queue.run(dm, async () => {});
			const choice = need((await h.client.read(card.ref))?.decision).choice;
			expect(await http(`/${card.ref}`)).toMatchObject({
				decision: { choice },
				origin: { kind: "personal", scheduled: true },
			});
			expect(h.effects.length + h.state.declines).toBe(1);
			expect(fixture.state.posts).toBe(1);
			expect([h.state.models, h.state.turns]).toEqual(counts);
		} finally {
			await h.close();
		}
	}, 30000);
	test("an owner-book receipt keeps the original assignment after an away-and-back edit", async () => {
		const identity = { provider: "discord", subject: ADA_DISCORD };
		const id = `discord:${ADA_DISCORD}`;
		const ledger = taskLedger({
			approvals: {
				tools: [toolName],
				async authorize(_tx, proof, location) {
					if (
						proof.surface !== "app" ||
						proof.identity !== id ||
						proof.principalId !== ADA_DISCORD ||
						location.draftSource
					)
						return;
					return {
						actor: { id, principalId: ADA_DISCORD, tier: "owner", name: "Ada" },
						identity,
						read: true,
						decide: true,
						stop: true,
						current: proof.current,
					};
				},
			},
		});
		const h = await managedWeb(true, { plugins: [ledger] });
		try {
			h.state.speakerOnly = true;
			const { services } = h.context;
			const owner = {
				...(await services.get(IDENTITY).speakerFor(ADA_DISCORD)),
				identity,
				id,
			};
			const service = services.get(TASK_LEDGER);
			const book = service.forOwner(owner);
			const task = await book.change(await book.create({ assignee: "finch" }), {
				kind: "newSession",
			});
			const conversationId = need(task.sessions[0]).conversationId;
			const handle = await need(h.agents.team.taskConversation)(
				owner,
				book,
				conversationId,
			);
			h.script("Waiting.");
			expect(await handle.handoff("Send")).toMatchObject({ ok: true });
			const ops = await h.sql`SELECT phase FROM approval_operations`;
			expect([...ops]).toEqual([{ phase: "open" }]);
			const card = need((await h.client.list())?.[0]);
			const loc = need(
				await h.client.visit((p) => need(service.approval)(p, card)),
			);
			const origin = {
				kind: "task",
				taskId: task.id,
				assignmentVersion: loc.assignmentVersion,
				conversationId,
				turnId: loc.turnId,
				agent: "finch",
			};
			const http = login(h);
			expect(await http()).toMatchObject({
				cards: [{ origin, ref: card.ref }],
				native: [],
			});
			await login(h, "owner2")(`/${card.ref}`, undefined, 404);
			const messages = need(await book.history(conversationId)).messages;
			expect(
				await http(`/${card.ref}/decision`, decision(card, "decline")),
			).toMatchObject({ origin, phase: "declined" });
			// Another, still-open hold may not inherit the restored seat.
			h.script("Waiting again.");
			expect(await handle.handoff("Send again")).toMatchObject({ ok: true });
			const open = need((await h.client.list())?.[0]);
			expect(open.ref).not.toBe(card.ref);
			const after = need(await book.history(conversationId)).messages;
			expect(after).toHaveLength(messages.length + 2);
			const updated = await book.change(
				await book.change(task, { kind: "assign", agent: "robin" }),
				{ kind: "assign", agent: "finch" },
			);
			expect(updated.assignmentVersion).not.toBe(loc.assignmentVersion);
			expect(await http(`/${card.ref}`)).toMatchObject({
				origin,
				phase: "declined",
			});
			await http(`/${open.ref}`, undefined, 404);
			await http(`/${open.ref}/decision`, decision(open), 404);
			expect(await http()).toMatchObject({ cards: [] });
			expect(need(await book.history(conversationId)).messages).toEqual(after);
			expect(h.state.declines).toBe(1);
			expect(h.effects).toEqual([]);
		} finally {
			await h.close();
		}
	}, 30000);
});
