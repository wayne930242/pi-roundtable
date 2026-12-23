import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { PocketActsPage } from "../api-types.ts";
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
		// Named twice, it is shown once.
		expect(await notebook.show(scope(), allowed, [loud, id], by)).toHaveLength(
			1,
		);
	});

	test("what is no id is refused before the database reads it", async () => {
		const restore = { kind: "restore" } as const;
		for (const id of ["", "scout", "1; DROP", crypto.randomUUID().slice(1)])
			for (const call of [
				() => notebook.read(scope(), allowed, id),
				() => notebook.save(scope(), allowed, id, restore, by()),
				() => notebook.show(scope(), allowed, [id], by),
			])
				await expect((async () => call())()).rejects.toMatchObject({
					status: 400,
					message: "Expected a UUID.",
				});
		expect(told).toEqual([]);
	});

	async function acts(note: string) {
		const response = await app.request(`/acts?note=${note}`);
		expect(response.status).toBe(200);
		return ((await response.json()) as PocketActsPage).acts;
	}

	test("an act says what started its turn, and once the turn has ended, which message it ended with", async () => {
		const [one, two] = [await note("one"), await note("two")];
		const archive = { kind: "archive" } as const;
		const due = { ...by(), cause: "schedule", caller: "Morning" } as const;
		const asked = by();
		await notebook.save(scope(), allowed, one, archive, due);
		await notebook.save(scope(), allowed, two, archive, asked);
		const [first] = await acts(one);
		expect(first).toMatchObject({ cause: "schedule", caller: "Morning" });
		expect(first).not.toHaveProperty("reply");
		expect(await acts(two)).toMatchObject([{ cause: null, caller: null }]);

		told = [];
		await notebook.ended(scope(), [due.id], 71);
		expect(told).toEqual([["changed", [one], true]]);
		expect(await acts(one)).toMatchObject([{ id: due.id, reply: 71 }]);
		// Another turn's act still waits for its own end, which posts nothing.
		expect((await acts(two))[0]).not.toHaveProperty("reply");
		await notebook.ended(scope(), [asked.id], null);
		expect(await acts(two)).toMatchObject([{ id: asked.id, reply: null }]);
	});

	test("a turn's end is kept with its owner's acts alone, and with the first word of it", async () => {
		const id = await note("mine");
		const act = by();
		await notebook.save(scope(), allowed, id, { kind: "archive" }, act);
		told = [];
		const other = { ...scope(), owner: "pocket-other" };
		await notebook.ended(other, [act.id], 5);
		expect((await acts(id))[0]).not.toHaveProperty("reply");
		await notebook.ended(scope(), [act.id], 6);
		await notebook.ended(scope(), [act.id], 7);
		expect(await acts(id)).toMatchObject([{ reply: 6 }]);
		expect(told).toEqual([["changed", [id], true]]);
	});

	test("a call that comes again under its own ids changes nothing more", async () => {
		const made = crypto.randomUUID() as string;
		const making = by();
		const create = { kind: "create", fields: { body: "once" } } as const;
		for (const changed of [true, false])
			expect(
				await notebook.save(scope(), allowed, made, create, making),
			).toMatchObject({ changed, row: { id: made, body: "once" } });
		const showing = by();
		for (let time = 0; time < 2; time++)
			await notebook.show(scope(), allowed, [made], () => showing);
		expect((await acts(made)).map(({ kind }) => kind)).toEqual([
			"show",
			"create",
		]);
	});

	test("a save names the fields it changed", async () => {
		const id = await note("same");
		const fields = { title: "New", body: "same", pinned: true };
		const edit = { kind: "edit", version: 1, fields } as const;
		expect(await notebook.save(scope(), allowed, id, edit, by())).toMatchObject(
			{ changed: true, fields: ["title", "pinned"] },
		);
	});
});
