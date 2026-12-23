import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type ChannelKey, SCHEDULES } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { SchedulesView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

describeDb("the schedules of a task over HTTP", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	beforeAll(async () => {
		app = await bootHandoff({ ownDatabase: true, schedules: true });
	}, 30_000);
	afterAll(async () => app?.stop());
	afterEach(async () => {
		delete app.controls.verify;
		await app.host.context.database()`DELETE FROM schedules`;
	});
	const schedules = () => app.host.context.services.get(SCHEDULES);
	const call = (path: string, who = "owner", init: RequestInit = {}) =>
		rest(app, path, { who, ...init });
	const list = async (who = "owner") => {
		const answer = await call("schedules", who);
		expect(answer.status).toBe(200);
		return ((await answer.json()) as SchedulesView).schedules;
	};
	async function scheduled(title: string) {
		const task = await app.book.change(
			await app.book.create({ title, assignee: "scout" }),
			{ kind: "newSession" },
		);
		const conversationId = task.sessions[0]?.conversationId;
		if (!conversationId) throw new Error("missing conversation");
		const channel: ChannelKey = `agenttask:${conversationId}`;
		const { id } = await schedules().create({
			channel,
			target: "personal",
			title: "Morning numbers",
			prompt: "Read them.",
			recurrence: {
				kind: "every",
				startDate: "2099-01-01",
				time: "08:00",
				everyDays: 1,
			},
			nextRun: new Date("2099-01-01T08:00:00Z"),
			createdById: app.owner,
			createdByName: "owner",
			createdTier: "owner",
		});
		return { task, conversationId, id };
	}

	test("the owner sees the task and its knight, not the channel key", async () => {
		const { task, conversationId, id } = await scheduled("Weekly numbers");
		expect(await list()).toMatchObject([
			{
				id,
				label: "Weekly numbers",
				task: {
					taskId: task.id,
					conversationId,
					title: "Weekly numbers",
					knight: "scout",
				},
			},
		]);
	});

	test("another owner is told neither the task's title nor its id", async () => {
		const { task } = await scheduled("Private numbers");
		const [seen] = await list("other");
		expect(seen?.task).toBeNull();
		const text = JSON.stringify(seen);
		expect(text).not.toContain("Private numbers");
		expect(text).not.toContain(task.id);
	});

	test("a finished or reassigned task's schedule stays listed, and the owner pauses, resumes and cancels it", async () => {
		const { task, id } = await scheduled("Finished numbers");
		await app.book.change(
			await app.book.change(task, { kind: "assign", agent: "guide" }),
			{ kind: "complete" },
		);
		// The conversation is still the first knight's.
		expect(await list()).toMatchObject([
			{ id, task: { title: "Finished numbers", knight: "scout" } },
		]);
		const patch = (paused: boolean) =>
			call(`schedules/${id}`, "owner", {
				method: "PATCH",
				body: JSON.stringify({ paused }),
			});
		expect((await patch(true)).status).toBe(200);
		expect(await list()).toMatchObject([{ id, paused: true, nextRun: null }]);
		expect((await patch(false)).status).toBe(200);
		expect((await list())[0]?.paused).toBeUndefined();
		expect(
			(await call(`schedules/${id}`, "owner", { method: "DELETE" })).status,
		).toBe(200);
		expect(await list()).toEqual([]);
	});

	test("a login that became another person's during the read is told nothing", async () => {
		await scheduled("Changed numbers");
		let checks = 0;
		app.controls.verify = async () => (++checks === 1 ? "owner" : "other");
		const answer = await call("schedules");
		expect(checks).toBeGreaterThan(1);
		expect(answer.status).toBe(404);
		expect(await answer.text()).not.toContain("Changed numbers");
	});
});
