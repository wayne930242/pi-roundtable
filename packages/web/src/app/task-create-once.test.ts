import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { TaskDetailView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { boot } from "../testing/task-runs-host.ts";

describeDb("a task that is asked for again", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot();
	}, 30_000);
	afterAll(async () => app?.stop());

	const create = (body: object) =>
		rest(app, "tasks", { method: "POST", body: JSON.stringify(body) });
	const make = async (body: object) => {
		const response = await create(body);
		expect(response.status).toBe(200);
		return (await response.json()) as TaskDetailView;
	};
	const named = async (title: string) =>
		(await app.book.list()).filter((one) => one.title === title);

	test("one request id makes one task, however often and however close together it comes", async () => {
		const requestId = crypto.randomUUID();
		const input = { requestId, title: "Sort the maps", assignee: "scout" };
		const [one, two] = await Promise.all([make(input), make(input)]);
		expect(two.id).toBe(one.id);
		// The first one counts: a retry changes nothing of it.
		const again = await make({ ...input, assignee: null });
		expect(again).toMatchObject({ id: one.id, assignee: "scout", version: 1 });
		expect(await named("Sort the maps")).toHaveLength(1);
		const other = await make({ ...input, requestId: crypto.randomUUID() });
		expect(other.id).not.toBe(one.id);
	});

	test("an answer that was lost after the commit is found by the same id", async () => {
		const input = {
			requestId: crypto.randomUUID(),
			title: "Fold the maps",
			assignee: null,
		};
		const { ledger } = app;
		const forOwner = ledger.forOwner;
		ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			return {
				...book,
				async create(...args) {
					await book.create(...args);
					throw new Error("connection lost after commit");
				},
			};
		};
		try {
			expect((await create(input)).ok).toBe(false);
		} finally {
			ledger.forOwner = forOwner;
		}
		expect(await named(input.title)).toHaveLength(1);
		const [kept] = await named(input.title);
		expect((await make(input)).id).toBe(kept?.id ?? "");
		expect(await named(input.title)).toHaveLength(1);
	});

	test("without an id every request makes a task, and an id has to be one", async () => {
		await make({ title: "Plain" });
		await make({ title: "Plain" });
		expect(await named("Plain")).toHaveLength(2);
		for (const requestId of ["", "one", 1, null])
			expect((await create({ requestId, title: "Bad" })).status).toBe(400);
		expect(await named("Bad")).toHaveLength(0);
	});
});
