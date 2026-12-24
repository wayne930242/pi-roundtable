import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { SCHEDULE_RUNS } from "../plugin-api/services.ts";
import { describeDb } from "../testing/database.ts";
import {
	must,
	type TaskHost,
	taskHost,
} from "../testing/task-background-fixture.ts";

// The first host migrates an empty database, which takes a busy machine more than five seconds.
setDefaultTimeout(20_000);

const hosts: TaskHost[] = [];
/** A host with a daily schedule of a task conversation, due tomorrow. */
async function boot(team?: string) {
	const h = await taskHost(team);
	hosts.push(h);
	const runs = h.host.context.services.get(SCHEDULE_RUNS);
	const by = h.speaker.principalId;
	return {
		...h,
		runs,
		tomorrow: { nextRun: new Date(Date.now() + 86_400_000) },
		async ask(schedule: number) {
			const requestId = crypto.randomUUID();
			return {
				requestId,
				answer: await runs.request(schedule, { requestId, by }),
			};
		},
	};
}
afterEach(async () => {
	for (const h of hosts.splice(0)) {
		await h.sql`DELETE FROM schedules`;
		await h.sql`DELETE FROM schedule_runs`;
		await h.stop();
	}
});

describeDb("a run asked for in a task conversation", () => {
	test("starts one turn there, as its owner's, and leaves the next run alone", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const saved = await h.store(channel, h.tomorrow);
		const { requestId, answer } = await h.ask(saved.id);
		expect(answer).toEqual({ ok: true });
		const before = h.runtime.turns.length;
		await h.tick();
		await h.tick();
		expect(h.runtime.turns.slice(before)).toMatchObject([
			{
				channel,
				agent: {
					name: "scout",
					task: { taskId: task.id, conversationId: id },
				},
				speaker: { principalId: h.speaker.principalId, tier: "owner" },
				provenance: "handoff",
				unattended: true,
			},
		]);
		expect(await h.schedules.get(saved.id)).toMatchObject({
			nextRun: saved.nextRun,
			lastStatus: "ran",
		});
		expect(await h.runs.find(requestId)).toMatchObject({
			state: "ended",
			why: "ran",
		});
	});

	test("is never sent again once dispatched, whatever fails after it", async () => {
		const h = await boot();
		const { channel } = await h.begin();
		const saved = await h.store(channel, h.tomorrow);
		const { requestId } = await h.ask(saved.id);
		const before = h.runtime.turns.length;
		const conversations = must(h.server.team.taskConversation);
		const submit = must(conversations.withSubmission);
		spyOn(conversations, "withSubmission").mockImplementation(
			async (...args) => {
				await submit(...args);
				throw new Error("the connection was lost");
			},
		);
		await h.tick();
		await h.tick();
		expect(h.runtime.turns).toHaveLength(before + 1);
		expect(await h.runs.find(requestId)).toMatchObject({
			state: "ended",
			why: "failed: the turn did not end as it should (the connection was lost)",
		});
	});

	test("waits for the task's running turn, and stops waiting when its schedule is paused", async () => {
		const h = await boot();
		const { id, channel } = await h.begin();
		const saved = await h.store(channel, h.tomorrow);
		for (const pause of [false, true]) {
			const { requestId } = await h.ask(saved.id);
			const turn = await h.occupy(id);
			const before = h.runtime.turns.length;
			await h.fire();
			await Bun.sleep(100);
			expect(h.runtime.turns).toHaveLength(before);
			if (pause) await h.schedules.update(channel, saved.id, { paused: true });
			await turn.release();
			await h.clock.idle();
			expect(h.runtime.turns).toHaveLength(before + (pause ? 0 : 1));
			expect(await h.runs.find(requestId)).toMatchObject({
				state: "ended",
				why: pause ? "skipped: it was paused while this run waited" : "ran",
			});
		}
	});

	test("is refused once the task is archived", async () => {
		const h = await boot();
		const { task, channel } = await h.begin();
		const saved = await h.store(channel, h.tomorrow);
		await h.book.change(must(await h.book.get(task.id)), { kind: "archive" });
		expect((await h.ask(saved.id)).answer).toEqual({
			ok: false,
			refused: "closed",
		});
	});
});
