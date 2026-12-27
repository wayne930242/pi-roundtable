import { afterAll, beforeAll, expect, test } from "bun:test";
import { taskChannel } from "../../domain/task-channel.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import { ownQuestion } from "../../routing/question-origin.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { describeDb } from "../../testing/database.ts";
import {
	must,
	type TaskHost,
	taskHost,
} from "../../testing/task-background-fixture.ts";
import type { TaskSession } from "./ledger.ts";

const team = crypto.randomUUID();
let h: TaskHost;
function turn({ conversationId, agent: name, taskId }: TaskSession) {
	const channel = taskChannel(conversationId);
	return {
		channel,
		speaker: h.speaker,
		agent: {
			name,
			home: channel,
			session: channel,
			task: { taskId, conversationId },
		},
	};
}
function coordinator() {
	const home = must(h.server.team.roomsOf("guide")[0]);
	return h.ledger.forTurn({
		speaker: h.speaker,
		channel: home,
		agent: { name: "guide", home, session: home },
	});
}

describeDb("the owner's present assignment", () => {
	beforeAll(async () => {
		h = await taskHost(team);
	}, 20000);
	afterAll(async () => {
		await h?.stop();
	});

	test("a direct assignment counts through progress, including when the coordinator prepared the link", async () => {
		const made = await coordinator().create({ title: "Numbers" });
		const assigned = await h.book.change(made, {
			kind: "assign",
			agent: "scout",
		});
		const task = await coordinator().change(assigned, { kind: "newSession" });
		const input = turn(must(task.sessions.at(-1)));
		const work = must(await h.ledger.ownWork?.(input));
		expect(work).toMatchObject({
			taskId: task.id,
			title: "Numbers",
			assignmentVersion: assigned.version,
		});
		await h.book.change(task, { kind: "progress", text: "Checking" });
		expect(await h.sql.begin(work.lock)).toBe(true);
	});

	test("lock holds the task against reassignment until the caller commits", async () => {
		const { task } = await h.begin();
		const work = must(
			await h.ledger.ownWork?.(turn(must(task.sessions.at(-1)))),
		);
		const competingLock = () =>
			h.sql.begin(async (tx) => {
				await tx`SELECT 1 FROM ledger_tasks WHERE id=${task.id} FOR UPDATE NOWAIT`;
				return true;
			});
		await h.sql.begin(async (tx) => {
			expect(await work.lock(tx)).toBe(true);
			await expect(competingLock()).rejects.toMatchObject({ errno: "55P03" });
		});
		expect(await competingLock()).toBe(true);
	});

	test("neither an agent's create nor its later assignment is the owner's, even if the owner opens the conversation", async () => {
		const guide = coordinator();
		const made = await guide.create({ assignee: "scout" });
		const task = await h.book.change(made, { kind: "newSession" });
		const own = must(h.ledger.ownWork);
		expect(await own(turn(must(task.sessions.at(-1))))).toBeUndefined();
		const assigned = await guide.change(await h.book.create(), {
			kind: "assign",
			agent: "scout",
		});
		const next = await h.book.change(assigned, { kind: "newSession" });
		expect(await own(turn(must(next.sessions.at(-1))))).toBeUndefined();
	});

	test("a draft assigned by the coordinator counts only once its owner starts this assignment", async () => {
		const draft = await h.book.create({
			title: "Check",
			description: "Read the totals.",
			work: {},
		});
		const assigned = await coordinator().change(draft, {
			kind: "assign",
			agent: "scout",
		});
		const origins: boolean[] = [];
		h.runtime.during = async (request) => {
			h.runtime.during = undefined;
			origins.push(await ownQuestion(request.channel, h.ledger));
		};
		const { session } = await h.book.startDraft(assigned, {
			requestId: crypto.randomUUID(),
			recheck: async () => {},
			veto: () => false,
		});
		expect(must(h.runtime.turns.at(-1)).handle?.cause).toBeUndefined();
		expect(origins).toEqual([true]);
		const input = turn(session);
		const work = must(await h.ledger.ownWork?.(input));
		expect(await h.sql.begin(work.lock)).toBe(true);
		const reassigned = await coordinator().change(
			must(await h.book.get(draft.id)),
			{ kind: "assign", agent: "scout" },
		);
		const next = await h.book.change(reassigned, { kind: "newSession" });
		expect(await h.sql.begin(work.lock)).toBe(false);
		expect(
			await h.ledger.ownWork?.(turn(must(next.sessions.at(-1)))),
		).toBeUndefined();
	});

	test("a worker, group, wrong channel, wrong principal, member or host has no work proof", async () => {
		const { task } = await h.begin();
		const input = turn(must(task.sessions.at(-1)));
		const own = must(h.ledger.ownWork);
		expect(await own(input)).toBeDefined();
		expect(await own({ ...input, agent: undefined })).toBeUndefined();
		expect(
			await own({ ...input, agent: { ...input.agent, group: "team" } }),
		).toBeUndefined();
		expect(await own({ ...input, channel: "app:agent.scout" })).toBeUndefined();
		expect(
			await own({ ...input, agent: { ...input.agent, name: "guide" } }),
		).toBeUndefined();
		expect(
			await own({ ...input, speaker: { ...h.speaker, tier: "member" } }),
		).toBeUndefined();
		for (const principalId of ["someone-else", SYSTEM_PRINCIPAL])
			expect(
				await own({ ...input, speaker: { ...h.speaker, principalId } }),
			).toBeUndefined();
	});

	for (const end of [
		"reassigned",
		"completed",
		"archived",
		"closed",
		"renamed",
		"replaced",
	]) {
		test(`when ${end}, neither a fresh lookup nor a proof from before the change works`, async () => {
			const { task, id } = await h.begin();
			const input = turn(must(task.sessions.at(-1)));
			const own = must(h.ledger.ownWork);
			const work = must(await own(input));
			expect(await h.sql.begin(work.lock)).toBe(true);
			try {
				switch (end) {
					case "reassigned":
						await h.book.change(task, { kind: "assign", agent: "scout" });
						break;
					case "completed":
						await h.book.change(task, { kind: "complete" });
						break;
					case "archived":
						await h.book.change(task, { kind: "archive" });
						break;
					case "closed":
						await h.sql`INSERT INTO ledger_campaign_closings (conversation_id,result,evidence,unfinished) VALUES (${id},'done','report','[]')`;
						break;
					case "renamed":
						await h.sql`UPDATE agents SET name='newname' WHERE guild_id=${team} AND name='scout'`;
						break;
					case "replaced":
						await h.sql`UPDATE agents SET created_at=created_at + interval '1 microsecond' WHERE guild_id=${team} AND name='scout'`;
				}
				expect(await h.sql.begin(work.lock)).toBe(false);
				expect(await own(input)).toBeUndefined();
			} finally {
				if (end === "renamed")
					await h.sql`UPDATE agents SET name='scout' WHERE guild_id=${team} AND name='newname'`;
			}
		});
	}

	test("only arrivals acquire a cause; an unlabelled errand carries the author's name", async () => {
		const { channel, id } = await h.begin();
		expect(must(h.runtime.turns.at(-1)).handle?.cause).toBeUndefined();
		const report = {
			channel,
			target: PERSONAL_TARGET.name,
			tier: "owner" as const,
			author: {
				principalId: h.speaker.principalId,
				id: h.speaker.id,
				name: "Reporter",
			},
			turnId: crypto.randomUUID(),
			text: "Report",
			report: true,
		};
		const origins: boolean[] = [];
		h.runtime.during = async (request) => {
			origins.push(await ownQuestion(request.channel, h.ledger));
		};
		const pending = await h.host.conversations.background(report);
		expect(pending.status).toBe("ran");
		expect(must(h.runtime.turns.at(-1)).handle?.cause).toEqual({
			kind: "report",
			name: "Reporter",
		});
		const cause = { kind: "schedule" as const, name: "Morning" };
		await h.host.conversations.background({
			...report,
			turnId: crypto.randomUUID(),
			cause,
		});
		expect(must(h.runtime.turns.at(-1)).handle?.cause).toEqual(cause);
		await (await h.open(id)).run("Again");
		h.runtime.during = undefined;
		expect(origins).toEqual([false, false, true]);
		expect(must(h.runtime.turns.at(-1)).handle?.cause).toBeUndefined();
	});
});
