import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { servicePair, silentLogger, testPlugin } from "pi-roundtable/testing";
import { type SettingsPage, WEB_APP } from "./coding-settings.ts";
import {
	CodingDesk,
	type CodingResult,
	coding,
	codingReport,
} from "./index.ts";
import { gate, request, stops } from "./testing/coding-fixture.ts";
import { change, fixture, git, removeTemp } from "./testing/repo-fixture.ts";

const repo = "sample/project";
const owner = {
	speaker: {
		id: "o",
		name: "Olive",
		tier: "owner" as const,
		principalId: "p-o",
	},
};
const viewer = { tier: "owner" as const };
const uuid =
	/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;

afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
	removeTemp();
});

async function boot(shelfDir: string) {
	const pages: SettingsPage[] = [];
	const ready = gate<void>();
	const aborted: string[] = [];
	const plugin = await testPlugin(
		coding({
			shelfDir,
			model: "faux/worker",
			maxWorkers: 1,
			worker: {
				async run(job, signal) {
					ready.resolve();
					await new Promise<void>((resolve) =>
						signal.addEventListener(
							"abort",
							() => {
								aborted.push(job.task);
								resolve();
							},
							{ once: true },
						),
					);
					return "done";
				},
			},
			onResult: async () => {},
		}),
		{
			services: [
				servicePair(WEB_APP, {
					registerPage: (page) => pages.push(page),
					pages: { changed: () => {} },
				}),
			],
		},
	);
	stops.push(() => plugin.stop());
	const first = await plugin.runTool(
		"repo_task",
		{ repo, task: "First" },
		owner,
	);
	await ready.promise;
	const second = await plugin.runTool(
		"repo_task",
		{ repo, task: "Second" },
		owner,
	);
	const page = pages[0];
	if (!page) throw new Error("missing page");
	const section = (await page.view(viewer)).sections.find(
		(s) => s.kind === "list",
	);
	if (section?.kind !== "list") throw new Error("missing tasks");
	const actions = section.rows.map((row) => row.actions?.[0]?.id ?? "");
	const list = () => plugin.runTool("repo_task_list", {}, owner);
	const cancel = (args: Record<string, unknown>) =>
		plugin.runTool("repo_task_cancel", args, owner);
	return {
		plugin,
		page,
		actions,
		aborted,
		list,
		cancel,
		receipts: [first, second],
	};
}

test("a restart reuses both numbers, never the running or queued Web and tool identities", async () => {
	const { shelf } = await fixture();
	await shelf.add(repo);
	const old = await boot(shelf.dir);
	const oldList = await old.list();
	await old.plugin.stop();
	const next = await boot(shelf.dir);
	const before = await next.list();
	for (const action of [
		...old.actions,
		"cancel:1",
		"cancel:2",
		"cancel:",
		"cancel:wrong",
	]) {
		expect(await next.page.act(viewer, action, {})).toMatchObject({
			ok: false,
		});
	}
	const keys = before.match(new RegExp(uuid, "g")) ?? [];
	const oldKeys = oldList.match(new RegExp(uuid, "g")) ?? [];
	expect(keys).toHaveLength(2);
	expect(oldKeys).toHaveLength(2);
	expect(new Set([...keys, ...oldKeys]).size).toBe(4);
	for (const [index, key] of keys.entries()) {
		expect(next.actions[index]).toBe(`cancel:${key}`);
		expect(next.actions[index]).toMatch(/^[A-Za-z0-9_.:-]{1,64}$/);
		expect(next.receipts[index]).toContain(key);
		expect(before).toContain(`#${index + 1} ${repo}`);
		expect(oldList).toContain(`#${index + 1} ${repo}`);
	}
	for (const args of [
		{ repo, id: 1 },
		{ repo, id: 2 },
		{ repo, id: 2, taskId: keys[0] },
		{ taskId: keys[0] },
		{ repo },
		{ repo, taskId: null },
		{ repo, taskId: 1 },
		{ repo, taskId: "1" },
		{ repo, taskId: "" },
		{ repo, taskId: `${keys[0]}x` },
		{ repo, taskId: oldKeys[0] },
		{ repo, taskId: oldKeys[1] },
		{ repo: "elsewhere/project", taskId: keys[0] },
		{ repo: "elsewhere/project", taskId: keys[1] },
	]) {
		const response = await next.cancel(args);
		expect(response).not.toMatch(/^(Stopped|Dropped)/);
	}
	expect(next.aborted).toEqual([]);
	expect(await next.list()).toBe(before);
	expect(await next.cancel({ repo, taskId: keys[1] })).toStartWith(
		"Dropped coding task #2",
	);
	expect(await next.cancel({ repo, taskId: keys[0] })).toStartWith(
		"Cancelled coding task #1",
	);
	expect(next.aborted).toEqual(["First"]);
	expect(await next.list()).toContain("No running");
});

test("a legacy call cannot drop a queued task or stop a running worker", async () => {
	const { shelf } = await fixture();
	await shelf.add(repo);
	const live = await boot(shelf.dir);
	const before = await live.list();
	const dropped = await live.cancel({ repo, id: 2 });
	const stopped = await live.cancel({ repo, id: 1 });
	expect([dropped, stopped]).toEqual([
		expect.stringContaining("taskId"),
		expect.stringContaining("taskId"),
	]);
	expect(live.aborted).toEqual([]);
	expect(await live.list()).toBe(before);
});

test("a queued UUID follows the task into its own worker and thread, never a successor", async () => {
	const { shelf } = await fixture();
	await shelf.add(repo);
	const started = [gate<void>(), gate<void>(), gate<void>()];
	const signals: AbortSignal[] = [];
	const ids: (string | undefined)[] = [];
	const texts: string[][] = [];
	const results: CodingResult[] = [];
	const desk = new CodingDesk({
		shelf,
		logger: silentLogger(),
		maxWorkers: 1,
		threads: {
			open: async (_origin, _title, initial) => {
				const thread = [initial ?? ""];
				texts.push(thread);
				return {
					id: String(texts.length),
					channel: "test:thread",
					mention: "thread",
					post: async () => {},
					close: async (text) => {
						thread.push(text ?? "");
					},
				};
			},
		},
		worker: {
			async run(job, signal) {
				ids.push(job.taskId);
				signals.push(signal);
				started[job.id - 1]?.resolve();
				await new Promise<void>((resolve) =>
					signal.addEventListener("abort", () => resolve(), { once: true }),
				);
				return "done";
			},
		},
		deliver: async (result) => {
			results.push(result);
		},
	});
	stops.push(() => desk.stop());
	const caller = {
		...request(),
		origin: "test:origin" as const,
		taskId: crypto.randomUUID(),
	};
	const tasks = await Promise.all([
		desk.start(caller),
		desk.start(caller),
		desk.start(caller),
	]);
	expect(tasks.map((task) => task.queuePosition)).toEqual([undefined, 1, 2]);
	// @ts-expect-error Old JavaScript callers may still pass the display number.
	expect((await desk.cancel(2, "Olive")).status).toBe("refused");
	const keys = tasks.map((task) => task.taskId);
	expect(new Set([...keys, caller.taskId]).size).toBe(4);
	for (const { job } of desk.tasks())
		expect(Reflect.set(job, "taskId", caller.taskId)).toBe(false);
	expect(desk.tasks().map((task) => task.job.taskId)).toEqual(keys);
	for (const [index, taskId] of keys.entries()) {
		await started[index]?.promise;
		expect(taskId).toMatch(uuid);
		expect(ids[index]).toBe(taskId);
		expect(signals[index]?.aborted).toBe(false);
		for (const stale of keys.slice(0, index))
			expect((await desk.cancel(stale, "Olive")).status).toBe("refused");
		expect(signals[index]?.aborted).toBe(false);
		const first = desk.cancel(taskId, "Olive");
		expect(await desk.cancel(taskId, "Olive")).toMatchObject({
			status: "refused",
			reason: expect.stringContaining("already stopping"),
		});
		expect(await first).toMatchObject({ status: "stopped", job: { taskId } });
		expect(signals[index]?.aborted).toBe(true);
	}
	await desk.idle();
	expect(results.map((result) => result.job.taskId)).toEqual(keys);
	for (const [index, key] of keys.entries()) {
		expect(texts[index]).toHaveLength(2);
		for (const text of texts[index] ?? []) {
			expect(text).toContain(key);
			for (const other of keys)
				if (other !== key) expect(text).not.toContain(other);
		}
	}
});

test("a cancellation accepted behind a shipping operation keeps the worker's commit and directory", async () => {
	const { shelf } = await fixture();
	const clone = await shelf.add(repo);
	const base = await git(clone, "rev-parse", "HEAD");
	const release = gate<void>();
	const finished = gate<void>();
	const results: CodingResult[] = [];
	let dir = "";
	const desk = new CodingDesk({
		shelf,
		logger: silentLogger(),
		deliver: async (result) => {
			results.push(result);
		},
		worker: {
			async run(job) {
				dir = job.dir;
				await change(dir);
				finished.resolve();
				return "Finished the change.";
			},
		},
	});
	const shipping = desk.ship(repo, () => release.promise);
	try {
		const job = await desk.start(request());
		await finished.promise;
		// Drain the worker's return and the integration gate's microtasks. Shipping still owns the clone.
		await new Promise<void>((resolve) => setImmediate(resolve));
		const command = desk.cancel(job.taskId, "Olive");
		release.resolve();
		expect(await command).toMatchObject({
			status: "stopped",
			dir,
			settled: true,
		});
		await desk.idle();
		const [result] = results;
		expect(results).toHaveLength(1);
		if (!result) throw new Error("missing report");
		expect(result).toMatchObject({
			outcome: { ok: true, report: "Finished the change." },
			integration: { status: "refused", dir },
			commits: [expect.stringContaining("Add change.txt")],
		});
		const text = codingReport(result, "now");
		expect(text).toContain("Finished the change.");
		expect(text).toContain(
			"Not merged: the task was cancelled by Olive after the worker finished but before integration",
		);
		expect(text).not.toContain("worker was stopped");
		expect(existsSync(dir)).toBe(true);
		expect(await git(clone, "rev-parse", "HEAD")).toBe(base);
	} finally {
		release.resolve();
		await shipping;
		await desk.stop();
	}
});

test("once integration starts a cancellation must not claim to have stopped it", async () => {
	const { shelf } = await fixture();
	const clone = await shelf.add(repo);
	const started = gate<void>();
	const release = gate<void>();
	const integrate = shelf.integrate.bind(shelf);
	shelf.integrate = async (tree) => {
		started.resolve();
		await release.promise;
		return integrate(tree);
	};
	const results: CodingResult[] = [];
	const desk = new CodingDesk({
		shelf,
		logger: silentLogger(),
		deliver: async (result) => {
			results.push(result);
		},
		worker: {
			async run(job) {
				await change(job.dir);
				return "done";
			},
		},
	});
	try {
		const job = await desk.start(request());
		await started.promise;
		const pending = desk.cancel(job.taskId, "Olive");
		release.resolve();
		expect(await pending).toMatchObject({
			status: "refused",
			reason: expect.stringContaining("Integration has started"),
		});
		await desk.idle();
		expect(results[0]?.integration?.status).toBe("merged");
		expect(await git(clone, "log", "-1", "--format=%s")).toBe("Add change.txt");
	} finally {
		release.resolve();
		await desk.stop();
	}
});
