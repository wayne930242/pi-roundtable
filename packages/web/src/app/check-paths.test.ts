import { afterEach, expect, test } from "bun:test";
import type { TurnResult } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { SpaceRun } from "../space/api-types.ts";
import { health } from "../space/example/health.ts";
import { until } from "../testing/app-fixture.ts";
import { pocketHost } from "../testing/pocket-host.ts";
import { OWNER, pressing, spaceHost } from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";

// The owner's other ways to a task, on a host whose coordinator looks over new ones.
describeDb("a task made elsewhere is looked over first too", () => {
	let stop: (() => Promise<void>) | undefined;
	afterEach(async () => {
		await stop?.();
		stop = undefined;
	});

	test("a Space button calls no knight, shows the check, and then waits for the owner", async () => {
		const { promise, resolve } = Promise.withResolvers<TurnResult>();
		const host = await spaceHost({
			reviewNewTasks: true,
			runTurn: () => promise,
		});
		stop = host.stop;
		const space = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [health],
		});
		const reaches = (state: SpaceRun["state"]) =>
			until(async () => {
				const run = (await host.view(space)).runs?.ask_health;
				return run?.state === state ? run : undefined;
			});
		const body = pressing("ask_health");
		const { task = "" } = await host.press(space, body);
		expect(await reaches("checking")).toMatchObject({ task });
		// The same press again is the same task; another one waits for this.
		expect(await host.press(space, body)).toMatchObject({ task });
		expect(
			await host.refused(
				host.request(`/${space}/press`, "POST", pressing("ask_health")),
			),
		).toMatchObject({ status: 409, code: "running" });
		await until(async () => host.turns.length || undefined);
		resolve({ ok: true, text: "No findings." });
		await reaches("waiting");
		const made = await (await host.book()).get(task);
		expect(made).toMatchObject({
			assignee: "health",
			sessions: [],
			check: { state: "failed", failure: "unfinished" },
		});
		expect(host.turns.map(({ agent }) => agent?.name)).toEqual(["guide"]);
	}, 30_000);

	test("a Space button starts the task its owner kept, whatever words the check gave it", async () => {
		const host = await spaceHost({ reviewNewTasks: true });
		stop = host.stop;
		const space = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [health],
		});
		const state = async () => (await host.view(space)).runs?.ask_health?.state;
		const { task: id = "" } = await host.press(space, pressing("ask_health"));
		await until(async () => (await state()) === "waiting" || undefined);
		// This host's coordinator submits nothing, so the findings are written in.
		await host.sql`UPDATE ledger_task_checks SET state='reviewed', failure=NULL, agent='guide', task_version=1,
			duplicate_check='None', document='Findings' WHERE task_id=${id}`;
		const book = await host.book();
		const made = await book.get(id);
		if (!made?.check) throw new Error("no check");
		const guard = { taskId: id, checkSession: async () => true };
		await book.ownerCheck?.({ ...guard, veto: () => false }).confirm({
			id: made.check.id,
			version: made.check.version,
			taskVersion: made.version,
			title: made.title,
			document: "The handoff as confirmed.",
			assignee: "health",
		});
		expect(await state()).toBe("unstarted");
		expect(await host.press(space, pressing("ask_health"))).toMatchObject({
			task: id,
		});
		await until(async () => (await state()) === "done" || undefined);
		expect(await book.list()).toHaveLength(1);
		expect(host.turns.at(-1)).toMatchObject({ agent: { name: "health" } });
	}, 30_000);

	test("a note's task goes to the coordinator with what the page submitted, and starts nobody", async () => {
		const app = await pocketHost(true, false, [], { reviewNewTasks: true });
		stop = app.stop;
		const id = crypto.randomUUID();
		await app.put(id, { title: "Letter", body: "not to be sent" });
		const create = {
			requestId: crypto.randomUUID(),
			title: "Write the letter",
			description: "Two paragraphs",
			assignee: "scout",
		};
		const { task } = await app.task(id, create);
		expect(task.check).toMatchObject({ fresh: true });
		// Sent again after a lost answer it is the same task.
		expect((await app.task(id, create)).task.id).toBe(task.id);
		const page = await app.page();
		expect(page.checks).toBe(true);
		expect(page.notes[0]?.tasks[0]).toMatchObject({
			id: task.id,
			check: { fresh: true },
		});
		const [made, ...others] = await app.book.list();
		expect(others).toEqual([]);
		expect(made).toMatchObject({ description: "Two paragraphs", sessions: [] });
		if (!made) throw new Error("missing task");
		await expect(
			Promise.resolve(
				app.book.startDraft?.(made, {
					requestId: crypto.randomUUID(),
					recheck: async () => undefined,
					veto: () => false,
				}),
			),
		).rejects.toMatchObject({ code: "conflict" });
	}, 30_000);
});
