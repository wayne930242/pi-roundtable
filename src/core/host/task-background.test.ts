import { afterEach, expect, test } from "bun:test";
import { describeDb } from "../testing/database.ts";
import {
	must,
	type TaskHost,
	taskHost,
} from "../testing/task-background-fixture.ts";

const FIVE = [
	"delegate_task",
	"schedule_cancel",
	"schedule_create",
	"schedule_list",
	"schedule_update",
];
const hosts: TaskHost[] = [];
async function boot(...args: Parameters<typeof taskHost>) {
	const h = await taskHost(...args);
	hosts.push(h);
	return h;
}
afterEach(async () => {
	for (const h of hosts.splice(0)) {
		await h.sql`DELETE FROM schedules`;
		await h.stop();
	}
});
const five = (tools: { tools: string[] }[]) =>
	tools
		.flatMap((extension) => extension.tools)
		.filter((name) => FIVE.includes(name))
		.sort();

describeDb("schedules and delegated work in a task conversation", () => {
	test("a task conversation has the tools of the knight's room", async () => {
		const h = await boot();
		const { scope } = await h.begin();
		const room = must(h.server.team.roomsOf("scout")[0]);
		expect(
			five(
				await h.host.sessionTools({ name: "scout", session: room, home: room }),
			),
		).toEqual(FIVE);
		expect(five(await h.host.sessionTools(scope))).toEqual(FIVE);
	});

	test("a due schedule starts a turn in its task conversation", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const { id: schedule } = await h.store(channel);
		const before = h.runtime.turns.length;
		await h.tick();
		expect(await h.status(schedule)).toBe("ran");
		expect(h.runtime.turns.slice(before)).toMatchObject([
			{
				channel,
				agent: {
					name: "scout",
					task: { taskId: task.id, conversationId: id },
				},
				speaker: { principalId: h.speaker.principalId, tier: "owner" },
			},
		]);
	});
});
