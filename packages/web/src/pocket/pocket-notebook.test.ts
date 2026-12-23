import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { pocketHost } from "../testing/pocket-host.ts";
import { Notebook } from "./notebook.ts";
import type { Check } from "./store.ts";

type App = Awaited<ReturnType<typeof pocketHost>>;

const allowed: Check = async () => {};
const by = () => ({
	id: crypto.randomUUID() as string,
	agent: "scout",
	caller: null,
	place: "web:agent.scout",
});

describeDb("the notebook as the host's own code uses it", () => {
	let app: App;
	let notebook: Notebook;
	let told: unknown[][];
	const scope = () => ({ team: app.team, owner: "pocket-owner" });
	beforeAll(async () => {
		app = await pocketHost();
	});
	beforeEach(() => {
		told = [];
		notebook = new Notebook(
			app.sql,
			{
				shut: (_scope, id) => told.push(["shut", id]),
				reworded: (_scope, id) => told.push(["reworded", id]),
			},
			{ changed: (_scope, ids, acts) => told.push(["changed", ids, acts]) },
		);
	});
	afterAll(async () => app?.stop());

	async function note(body: string) {
		const id = crypto.randomUUID() as string;
		await app.put(id, { body });
		return id;
	}

	test("a save says whose it is, and one of the person is told as no knight's", async () => {
		const id = await note("mine");
		const fields = { body: "mine still" };
		const edit = { kind: "edit", version: 1, fields } as const;
		await notebook.save(scope(), allowed, id, edit, null);
		expect(told.at(-1)).toEqual(["changed", [id], false]);
		await notebook.save(scope(), allowed, id, { kind: "archive" }, by());
		expect(told.at(-1)).toEqual(["changed", [id], true]);
		// @ts-expect-error: a writer that forgets whose change it is would leave no record of it.
		const forgetful = () => notebook.save(scope(), allowed, id, edit);
		expect(forgetful).toBeFunction();
	});

	test("a note is the same by its id in capitals, and is told by the one id it has", async () => {
		const id = await note("same");
		const loud = id.toUpperCase();
		expect(await notebook.read(scope(), allowed, loud)).toMatchObject({ id });
		const saved = { kind: "archive" } as const;
		await notebook.save(scope(), allowed, loud, saved, by());
		expect(told).toEqual([
			["shut", id],
			["changed", [id], true],
		]);
		const { id: _id, ...shown } = by();
		// Named twice, it is shown once.
		expect(
			await notebook.show(scope(), allowed, [loud, id], shown),
		).toHaveLength(1);
	});

	test("what is no id is refused before the database reads it", async () => {
		const { id: _id, ...shown } = by();
		const restore = { kind: "restore" } as const;
		for (const id of ["", "scout", "1; DROP", crypto.randomUUID().slice(1)])
			for (const call of [
				() => notebook.read(scope(), allowed, id),
				() => notebook.save(scope(), allowed, id, restore, by()),
				() => notebook.show(scope(), allowed, [id], shown),
			])
				await expect((async () => call())()).rejects.toMatchObject({
					status: 400,
					message: "Expected a UUID.",
				});
		expect(told).toEqual([]);
	});
});
