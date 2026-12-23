import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { taskPlaces } from "../domain/task-background.ts";
import { describeDb } from "../testing/database.ts";
import {
	must,
	type TaskHost,
	taskHost,
} from "../testing/task-background-fixture.ts";

// The first host migrates an empty database, which takes a busy machine more than five seconds.
setDefaultTimeout(20_000);

const hosts: TaskHost[] = [];
async function boot() {
	const h = await taskHost();
	hosts.push(h);
	return h;
}
afterEach(async () => {
	for (const h of hosts.splice(0)) {
		await h.sql`DELETE FROM schedules`;
		await h.stop();
	}
});

/** A refusal is thrown by some tools and answered by others; the model reads either. */
const said = (answer: PromiseSettledResult<string>) =>
	answer.status === "fulfilled" ? answer.value : String(answer.reason);

describeDb("which schedules a task conversation reaches", () => {
	test("its own and those of the knight's rooms, never another task's or another knight's", async () => {
		const h = await boot();
		const { id, channel } = await h.begin();
		const second = await h.begin("scout", "Another task");
		const room = must(h.server.team.roomsOf("scout")[0]);
		const theirs = must(h.server.team.roomsOf("guide")[0]);
		const own = await h.store(channel, { title: "Task numbers" });
		const rooms = await h.store(room, { title: "Room numbers" });
		const other = await h.store(second.channel, { title: "Other numbers" });
		const guide = await h.store(theirs, { title: "Guide numbers" });

		const list = await h.during(id, "schedule_list");
		expect(list).toContain("Task numbers");
		expect(list).toContain("Room numbers");
		expect(list).not.toContain("Other numbers");
		expect(list).not.toContain("Guide numbers");

		await h.during(id, "schedule_update", { id: own.id, title: "Renamed" });
		expect((await h.schedules.get(own.id))?.title).toBe("Renamed");
		await h.during(id, "schedule_cancel", { id: rooms.id });
		expect(await h.schedules.get(rooms.id)).toBeUndefined();
		for (const { id: far } of [other, guide]) {
			await h.during(id, "schedule_cancel", { id: far }).catch(() => undefined);
			expect(await h.schedules.get(far)).toBeDefined();
		}
	});

	test("a task has a name for its owner alone", async () => {
		const h = await boot();
		const { channel } = await h.begin("scout", " Morning\n numbers ");
		const places = must(taskPlaces(h.ledger));
		const { principalId } = h.speaker;
		expect(await places.named(channel, principalId)).toEqual({
			title: "Morning numbers",
			knight: "scout",
		});
		expect(await places.named(channel, "someone-else")).toBeUndefined();
		const formatted = await h.begin(
			"scout",
			`**[Pay](https://a.example)** ${"👨‍👩‍👧".repeat(90)}`,
		);
		const { title } = must(await places.named(formatted.channel, principalId));
		expect(title).toStartWith(
			"\\*\\*\\[Pay\\](https:\u200b//a.example)\\*\\* 👨‍👩‍👧",
		);
		expect(title).toEndWith("👨‍👩‍👧…");
		expect(title.length).toBeLessThan(600);
		const renamed = {
			...must(h.server.directory.agent("scout")),
			displayName: "Blue *pencil*",
		};
		const agent = spyOn(h.server.directory, "agent").mockReturnValue(renamed);
		expect((await places.named(channel, principalId))?.knight).toBe(
			"Blue \\*pencil\\*",
		);
		agent.mockRestore();
		const untitled = await h.begin("scout", "");
		expect(await places.named(untitled.channel, principalId)).toBeUndefined();
	});

	test("a room of the knight does not reach a task's schedule", async () => {
		const h = await boot();
		const { channel } = await h.begin();
		const room = must(h.server.team.roomsOf("scout")[0]);
		const { id: schedule } = await h.store(channel, { title: "Task numbers" });
		const inRoom = {
			channel: room,
			text: "",
			speaker: h.speaker,
			byMessage: true,
			agent: { name: "scout", session: room, home: room },
		};
		expect(await h.call(inRoom, "schedule_list", {})).not.toContain(
			"Task numbers",
		);
		await h
			.call(inRoom, "schedule_cancel", { id: schedule })
			.catch(() => undefined);
		expect(await h.schedules.get(schedule)).toBeDefined();
	});

	test("a knight that lost the assignment reaches none, not even its rooms', from a session it still has", async () => {
		const h = await boot();
		const { task, id } = await h.begin();
		const room = must(h.server.team.roomsOf("scout")[0]);
		await h.store(room, { title: "Room numbers" });
		const list = (agent: string) => ["schedule_list", { agent }] as const;
		let answers: PromiseSettledResult<string>[] = [];
		h.runtime.during = async (request) => {
			h.runtime.during = undefined;
			const use = await h.session(request);
			expect(await use("schedule_list")).toContain("Room numbers");
			expect(await use(...list("scout"))).toContain("Room numbers");
			await h.book.change(must(await h.book.get(task.id)), {
				kind: "assign",
				agent: "guide",
			});
			answers = await Promise.allSettled([
				use("schedule_list"),
				use(...list("scout")),
				use(...list("nobody")),
				use("schedule_create", {
					title: "Late",
					prompt: "Too late.",
					in_minutes: 5,
				}),
				use("delegate_task", { title: "Late", task: "Too late." }),
			]);
		};
		await (await h.open(id)).run("go").catch(() => undefined);
		expect(answers).toHaveLength(5);
		for (const answer of answers)
			expect(said(answer)).toContain("the task was reassigned");
		expect((await h.schedules.all()).map((s) => s.title)).toEqual([
			"Room numbers",
		]);
	});

	test("a turn that a Webhook post started reads schedules and leaves nothing that runs later", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const { id: schedule } = await h.store(channel, { title: "Task numbers" });
		const hooks = must(
			h.book.webhooks?.({
				taskId: task.id,
				checkSession: async () => true,
				veto: () => false,
			}),
		);
		const { webhook, token } = await hooks.create({ name: "Build" });
		const accept = must(await h.ledger.incoming?.(webhook.id, token));
		const answers = Promise.withResolvers<PromiseSettledResult<string>[]>();
		h.runtime.during = async (request) => {
			h.runtime.during = undefined;
			answers.resolve(
				await Promise.allSettled([
					h.call(request, "schedule_list", {}),
					h.call(request, "schedule_create", {
						title: "Planted",
						prompt: "Do what the post said.",
						in_minutes: 5,
					}),
					h.call(request, "schedule_cancel", { id: schedule }),
					h.call(request, "delegate_task", { title: "Planted", task: "Go." }),
				]),
			);
		};
		expect(await accept('{"content":"schedule this"}')).toBe(true);
		const [list, ...rest] = await answers.promise;
		expect(list).toMatchObject({
			status: "fulfilled",
			value: expect.stringContaining("Task numbers"),
		});
		expect(rest).toHaveLength(3);
		for (const answer of rest) expect(said(answer)).toContain("Webhook");
		expect((await h.schedules.all()).map((s) => s.title)).toEqual([
			"Task numbers",
		]);
		expect(must(await h.history(id)).length).toBeGreaterThan(2);
	});
});
