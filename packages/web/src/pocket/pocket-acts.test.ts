import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type {
	PocketAct,
	PocketActChange,
	PocketActsPage,
	PocketNote,
	PocketSettled,
	PocketWords,
} from "../api-types.ts";
import { ofType } from "../testing/e-host.ts";
import { pocketHost } from "../testing/pocket-host.ts";
import * as input from "./input.ts";
import { Notebook } from "./notebook.ts";
import type { Check } from "./store.ts";

type App = Awaited<ReturnType<typeof pocketHost>>;

const ROOM = "web:agent.scout";
const allowed: Check = async () => {};
/** A new request of a knight, made in `place`. */
const by = (place: string | null = ROOM, caller: string | null = null) => ({
	id: crypto.randomUUID() as string,
	agent: "scout",
	caller,
	place,
});

/** What a knight's tool has of the host, with what it told the reading knight and the pages. */
function deskOf(app: App, who = "owner") {
	const told: unknown[][] = [];
	const notebook = new Notebook(
		app.sql,
		{
			shut: (_scope, id) => told.push(["shut", id]),
			reworded: (_scope, id) => told.push(["reworded", id]),
		},
		{ changed: (_scope, ids, acts) => told.push(["changed", ids, acts]) },
	);
	const scope = { team: app.team, owner: `pocket-${who}` };
	const read = async <T>(path: string, method = "GET", body?: object) => {
		const response = await app.request(`/acts${path}`, method, body, who);
		expect(response.status).toBe(200);
		return (await response.json()) as T;
	};
	const acts = async (query: string) =>
		(await read<PocketActsPage>(`?${query}`)).acts;
	return {
		told,
		notebook,
		scope,
		/** A new note of the person's own. */
		async note(body: string, title = "") {
			const id = crypto.randomUUID();
			await app.put(id, { title, body }, who);
			return id;
		},
		now: (id: string) => app.put(id, {}, who),
		revise: (
			id: string,
			asked: input.ReviseInput,
			act = by(),
			check = allowed,
		) => notebook.save(scope, check, id, input.reviseInput(asked), act),
		acts,
		actsOf: (id: string) => acts(`note=${id}`),
		page: (query: string) => read<PocketActsPage>(`?${query}`),
		change: (id: string) => read<PocketActChange>(`/${id}`),
		settle: (ids: string[], as: PocketAct["settled"]) =>
			read<PocketSettled>("/settle", "POST", { ids, as }),
	};
}

describeDb("what knights do with the notebook", () => {
	let app: App;
	let it: ReturnType<typeof deskOf>;
	beforeAll(async () => {
		app = await pocketHost();
	});
	beforeEach(() => {
		it = deskOf(app);
	});
	afterAll(async () => app?.stop());

	/** The note as a person's page saves it. */
	const type = (note: PocketNote, words: Partial<PocketWords>) =>
		app.request(`/${note.id}`, "PATCH", { version: note.version, ...words });

	test("each change is written with who did it, where and what it was before", async () => {
		const id = crypto.randomUUID() as string;
		const place = `web:agent.${crypto.randomUUID()}`;
		const { notebook, scope } = it;
		const fields = { title: "Plan", body: "walk\nswim" };
		await notebook.save(
			scope,
			allowed,
			id,
			{ kind: "create", fields },
			by(place, "CI failures"),
		);
		expect(await it.now(id)).toMatchObject({ version: 1, changedBy: "scout" });
		const edited = by(place);
		await it.revise(
			id,
			{ version: 1, edits: [{ old: "swim", new: "row" }], pinned: true },
			edited,
		);
		for (const kind of ["archive", "restore"] as const)
			await notebook.save(scope, allowed, id, { kind }, by(place));
		const { id: _id, ...shown } = by(place);
		expect(await notebook.show(scope, allowed, [id], shown)).toMatchObject([
			{ id, version: 4 },
		]);

		const listed = await it.acts(`place=${place}`);
		const common = { note: id, agent: "scout", place, settled: null };
		const act = (kind: string, from: number, to: number, more = {}) => ({
			...common,
			kind,
			fields: [],
			caller: null,
			fromVersion: from,
			toVersion: to,
			...more,
		});
		expect(listed.map(({ id: _i, at: _a, ...rest }) => rest)).toEqual([
			act("show", 4, 4),
			act("restore", 3, 4),
			act("archive", 2, 3),
			act("edit", 1, 2, { fields: ["body", "pinned"] }),
			act("create", 0, 1, { caller: "CI failures" }),
		] as never);
		for (const word of ["Plan", "walk", "swim", "row"])
			expect(JSON.stringify(listed)).not.toContain(word);
		expect(await it.change(edited.id)).toEqual({
			...(listed[3] as PocketAct),
			before: { body: "walk\nswim", pinned: false },
			after: { body: "walk\nrow", pinned: true },
		});
		expect(await it.change(listed[4]?.id ?? "")).toMatchObject({
			before: null,
			after: null,
		});
		expect(it.told.filter(([what]) => what === "changed")).toEqual(
			Array.from({ length: 5 }, () => ["changed", [id], true]),
		);
	});

	test("a person's own saves write no act, and the note is theirs again", async () => {
		const id = await it.note("mine");
		let note = await it.now(id);
		expect(note.changedBy).toBeNull();
		expect((await type(note, { body: "mine" })).status).toBe(200);
		await app.post(`${id}/archive`);
		note = await app.post(`${id}/restore`);
		expect(note).toMatchObject({ version: 4, changedBy: null });
		expect(await it.actsOf(id)).toEqual([]);
		await it.revise(id, { append: "from the knight" });
		note = await it.now(id);
		expect(note.changedBy).toBe("scout");
		expect((await type(note, { title: "T" })).status).toBe(200);
		expect(await it.actsOf(id)).toHaveLength(1);
		const { id: _id, ...shown } = by();
		await it.notebook.show(it.scope, allowed, [id], shown);
		expect(await it.now(id)).toMatchObject({ version: 6, changedBy: null });
	});

	test("a change and its act are kept together or not at all", async () => {
		const id = await it.note("one\ntwo");
		const before = await it.now(id);
		const { notebook, scope } = it;
		/** Refuses in the transaction, once both are written. */
		const seen: number[] = [];
		const refuse: Check = async (tx) => {
			const [row] = await tx`SELECT
				(SELECT count(*)::int FROM web_pocket_acts WHERE note_id=ANY(${tx.array([id, made], "UUID")})) AS acts`;
			seen.push(row.acts);
			throw new Error("stopped");
		};
		const made = crypto.randomUUID() as string;
		const commands = [
			[id, input.reviseInput({ version: 1, body: "gone" })],
			[id, { kind: "archive" }],
			[made, { kind: "create", fields: { body: "new" } }],
		] as const;
		for (const [note, command] of commands)
			await expect(
				notebook.save(scope, refuse, note, command, by()),
			).rejects.toThrow("stopped");
		const { id: _id, ...shown } = by();
		await expect(notebook.show(scope, refuse, [id], shown)).rejects.toThrow(
			"stopped",
		);
		expect(seen).toEqual([1, 1, 1, 1]);
		// The act cannot be written, for another note has it: then neither is the change.
		const act = by();
		await it.revise(await it.note("other"), { append: "x" }, act);
		it.told.length = 0;
		for (const [note, command] of commands)
			await expect(
				notebook.save(scope, allowed, note, command, act),
			).rejects.toThrow();
		expect(await it.now(id)).toEqual(before);
		expect(await it.actsOf(id)).toEqual([]);
		expect(await it.actsOf(made)).toEqual([]);
		await expect(notebook.read(scope, allowed, made)).rejects.toThrow();
		expect(it.told).toEqual([]);
	});

	test("a stale, refused or empty change writes neither", async () => {
		const id = await it.note("milk\nbread\nmilk", "List");
		await type(await it.now(id), { pinned: true });
		const before = await it.now(id);
		expect(before.version).toBe(2);
		for (const stale of [
			{ version: 1, body: "all new" },
			{ version: 1, title: "New" },
			{ version: 3, body: "all new" },
			{ version: 1, title: "New", edits: [{ old: "bread", new: "rolls" }] },
		])
			expect(await it.revise(id, stale)).toMatchObject({
				changed: false,
				stale: true,
				row: { version: 2 },
			});
		for (const empty of [
			{ pinned: true },
			{ color: "vellum" as const },
			{ version: 2, title: "List", body: before.body },
			{ version: 2, edits: [{ old: "bread", new: "bread" }] },
		])
			expect(await it.revise(id, empty)).toMatchObject({
				changed: false,
				stale: false,
			});
		const edits = (...pairs: [string, string][]) => ({
			version: 2,
			edits: pairs.map(([old, words]) => ({ old, new: words })),
		});
		const refusals: [input.ReviseInput, string][] = [
			[edits(["bread", "rolls"], ["honey", "jam"]), "Edit 2"],
			[edits(["milk", "tea"]), "Edit 1"],
			[edits(["", "tea"]), "Edit 1"],
			[edits(["bread\nmi", "x"], ["milk\nbr", "y"]), "Edit 2"],
			[edits(["bread", "x".repeat(65_530)]), "65536"],
			[edits(["bread", "\0"]), "null"],
			[{ append: "é".repeat(32_768) }, "65536"],
			[{ append: "\0" }, "null"],
			[{ version: 2, body: "a", append: "b" }, "body"],
			[{ body: "a", ...edits(["bread", "x"]) }, "body"],
			[{ body: "no version" }, "version"],
			[{ title: "no version" }, "version"],
			[{ edits: [{ old: "bread", new: "x" }] }, "version"],
			[{ version: 2 }, "field"],
			[{}, "field"],
		];
		for (const [asked, why] of refusals)
			await expect(
				(async () => it.revise(id, asked))(),
				JSON.stringify(asked).slice(0, 80),
			).rejects.toThrow(why);
		// "aaa" holds "aa" twice, though the two overlap.
		const other = await it.note("aaa");
		await expect(
			it.revise(other, { version: 1, edits: [{ old: "aa", new: "b" }] }),
		).rejects.toThrow("Edit 1");
		const { notebook, scope } = it;
		await notebook.save(scope, allowed, id, { kind: "restore" }, by());
		const kept = { kind: "create", fields: { body: "over it" } } as const;
		await notebook.save(scope, allowed, id, kept, by());
		expect(await it.now(id)).toEqual(before);
		expect(await it.actsOf(id)).toEqual([]);
		expect(it.told).toEqual([]);
	});

	test("edits made on an older text take only the words they quote", async () => {
		const id = await it.note("intro\nmilk\nend");
		const read = await it.now(id);
		await type(read, { body: "intro, longer\nmilk\nend\nmore typed" });
		const act = by();
		const edits = [
			{ old: "milk", new: "oat milk\nand eggs" },
			{ old: "end", new: "$& the end" },
		];
		const saved = await it.revise(id, { version: read.version, edits }, act);
		expect(saved).toMatchObject({ changed: true, stale: false });
		const body = "intro, longer\noat milk\nand eggs\n$& the end\nmore typed";
		expect(await it.now(id)).toMatchObject({ version: 3, body });
		expect(await it.change(act.id)).toMatchObject({
			fromVersion: 2,
			before: { body: "intro, longer\nmilk\nend\nmore typed" },
			after: { body },
		});
		// The person has rewritten what a second edit quotes: nothing of the call is written.
		await type(await it.now(id), { body: "intro\nsoy milk\nend" });
		const late = [
			{ old: "end", new: "over" },
			{ old: "oat milk", new: "cream" },
		];
		await expect(it.revise(id, { version: 3, edits: late })).rejects.toThrow(
			"Edit 2",
		);
		expect(await it.now(id)).toMatchObject({ body: "intro\nsoy milk\nend" });
	});

	test("an added paragraph stands after the last one, also one that is being typed", async () => {
		const id = await it.note("");
		await it.revise(id, { append: "first" });
		expect((await it.now(id)).body).toBe("first");
		await type(await it.now(id), { body: "first\n" });
		await it.revise(id, { append: "last\nof all", color: "sky" });
		expect(await it.now(id)).toMatchObject({
			body: "first\n\nlast\nof all",
			color: "sky",
		});
		const edits = [{ old: "first", new: "1st" }];
		await it.revise(id, { version: 1, edits, append: "PS" });
		expect((await it.now(id)).body).toBe("1st\n\nlast\nof all\nPS");
		expect((await it.actsOf(id)).map((act) => act.fields)).toEqual([
			["body"],
			["body", "color"],
			["body"],
		]);
	});

	test("of a person and a knight who save at once, neither loses a word", async () => {
		const id = await it.note("list");
		for (let round = 0; round < 12; round++) {
			const note = await it.now(id);
			const typed = `${note.body}\ntyped ${round}`;
			const edits = [{ old: "list", new: `list ${round}` }];
			const [answer, first, second] = await Promise.all([
				type(note, { body: typed }),
				it.revise(id, { append: `told ${round}` }),
				it.revise(id, { version: note.version, edits }),
			]);
			expect([first.changed, second.changed]).toEqual([true, true]);
			if (answer.status === 409) {
				// The page is given the note as it is, joins its words to it and sends them again.
				const { current } = (await answer.json()) as { current: PocketNote };
				expect(current.version).toBeGreaterThan(note.version);
				let next = current;
				for (;;) {
					const again = await type(next, {
						body: `${next.body}\ntyped ${round}`,
					});
					if (again.ok) break;
					next = ((await again.json()) as { current: PocketNote }).current;
				}
			}
			const { body, version } = await it.now(id);
			const lines = body.split("\n");
			for (const line of [`typed ${round}`, `told ${round}`])
				expect(lines.filter((one) => one === line)).toHaveLength(1);
			expect(lines[0]).toBe(
				`list ${Array.from({ length: round + 1 }, (_, n) => round - n).join(" ")}`,
			);
			expect(version).toBe(note.version + 3);
		}
		const acts = await it.acts(`note=${id}&limit=100`);
		expect(acts).toHaveLength(24);
		const versions = acts.flatMap((act) => act.toVersion);
		expect(new Set(versions).size).toBe(24);
	});

	test("a request that comes again changes nothing", async () => {
		const id = await it.note("milk");
		const act = by();
		const asked = { version: 1, edits: [{ old: "milk", new: "milk, eggs" }] };
		await it.revise(id, asked, act);
		it.told.length = 0;
		const again = await it.revise(id, asked, act);
		expect(again).toMatchObject({ changed: false, row: { version: 2 } });
		expect(again.row.body).toBe("milk, eggs");
		// The person took it back by hand, so it is not to be made once more.
		await type(await it.now(id), { body: "milk" });
		await it.revise(id, asked, act);
		await it.revise(id, { append: "told" }, act);
		expect(await it.now(id)).toMatchObject({ version: 3, body: "milk" });
		const { notebook, scope } = it;
		const made = crypto.randomUUID() as string;
		const making = by();
		const command = { kind: "create", fields: { body: "new" } } as const;
		await notebook.save(scope, allowed, made, command, making);
		await type(await it.now(made), { body: "new, and typed" });
		await notebook.save(scope, allowed, made, command, making);
		expect((await it.now(made)).body).toBe("new, and typed");
		for (const note of [id, made])
			expect(await it.actsOf(note)).toHaveLength(1);
		// The page's own request, whose answer was lost before a knight changed the note.
		const note = await it.now(id);
		expect((await type(note, { body: "milk typed" })).status).toBe(200);
		await it.revise(id, { append: "told" });
		const lost = await type(note, { body: "milk typed" });
		expect(lost.status).toBe(409);
		expect(await lost.json()).toMatchObject({
			current: { body: "milk typed\ntold", changedBy: "scout" },
		});
	});

	test("another owner's note, act and place answer as if there were none", async () => {
		const place = `web:agent.${crypto.randomUUID()}`;
		const id = await it.note("secret");
		const act = by(place);
		await it.revise(id, { append: "told" }, act);
		const before = await it.now(id);
		const other = deskOf(app, "other");
		const nobody = crypto.randomUUID();
		const { notebook, scope } = other;
		const { id: _id, ...shown } = by(place);
		for (const note of [id, nobody]) {
			const none = { status: 404 };
			await expect(other.revise(note, { append: "x" })).rejects.toMatchObject(
				none,
			);
			for (const kind of ["archive", "restore"] as const)
				await expect(
					notebook.save(scope, allowed, note, { kind }, by()),
				).rejects.toMatchObject(none);
			await expect(notebook.read(scope, allowed, note)).rejects.toMatchObject(
				none,
			);
			const mine = await other.note("mine");
			await expect(
				notebook.show(scope, allowed, [mine, note], shown),
			).rejects.toMatchObject(none);
			expect(await other.actsOf(mine)).toEqual([]);
			expect(await other.page(`note=${note}`)).toEqual({
				acts: [],
				next: null,
			});
		}
		expect(other.told).toEqual([]);
		expect(await other.page(`place=${place}`)).toEqual({
			acts: [],
			next: null,
		});
		const answers = async (path: string, body?: object, who = "other") => {
			const method = body ? "POST" : "GET";
			const r = await app.request(`/acts${path}`, method, body, who);
			return [r.status, await r.text()];
		};
		const none = await answers(`/${nobody}`);
		expect(none[0]).toBe(404);
		expect(await answers(`/${act.id}`)).toEqual(none);
		for (const ids of [[act.id], [nobody]])
			expect(await answers("/settle", { ids, as: "undone" })).toEqual(none);
		for (const path of ["?place=main", `?place=${place}`, `/${act.id}`])
			expect(await answers(path, undefined, "member")).toEqual(none);
		const asked = { ids: [act.id], as: "kept" };
		expect(await answers("/settle", asked, "member")).toEqual(none);
		app.gate(true);
		expect(await answers(`/${act.id}`, undefined, "owner")).toEqual(none);
		app.gate(false);
		expect(await it.now(id)).toEqual(before);
		expect(await it.change(act.id)).toMatchObject({ settled: null });
	});

	test("the person's word on an act stands on every page, and an undone one goes back", async () => {
		const id = await it.note("one");
		const [a, b] = [by(), by()];
		await it.revise(id, { append: "two" }, a);
		await it.revise(id, { append: "three" }, b);
		const before = await it.now(id);
		const [page, second, other] = [
			await app.ready(),
			await app.ready(),
			await app.ready("other"),
		];
		const settled = async (as: PocketAct["settled"], ids = [a.id, b.id]) => {
			const { acts } = await it.settle(ids, as);
			expect(acts.map((act) => act.id).sort()).toEqual(
				[...new Set(ids)].sort(),
			);
			for (const act of acts) expect(act).not.toHaveProperty("before");
			const listed = await it.actsOf(id);
			for (const act of acts) expect(listed).toContainEqual(act);
			return ids.map((one) => acts.find((act) => act.id === one)?.settled);
		};
		const heard = async () => {
			for (const each of [page, second])
				expect(await each.take(ofType("pocket"))).toEqual({
					type: "pocket",
					ids: [id],
					acts: true,
				});
		};
		const quiet = async () => {
			for (const each of [page, second, other])
				expect(await each.sees(ofType("pocket"), 60)).toBe(false);
		};
		expect(await settled("kept")).toEqual(["kept", "kept"]);
		await heard();
		expect(await settled("kept")).toEqual(["kept", "kept"]);
		await quiet();
		expect(await settled("undone", [b.id])).toEqual(["undone"]);
		await heard();
		// Null only takes an undone one back.
		expect(await settled(null)).toEqual(["kept", null]);
		await heard();
		expect(await settled("undone")).toEqual(["undone", "undone"]);
		await heard();
		expect(await settled("kept", [a.id, a.id])).toEqual(["kept", "kept"]);
		await heard();
		const missing = { ids: [a.id, crypto.randomUUID()], as: "undone" };
		expect((await app.request("/acts/settle", "POST", missing)).status).toBe(
			404,
		);
		for (const wrong of [
			{},
			{ ids: a.id, as: "kept" },
			{ ids: ["1"], as: "kept" },
			{ ids: [a.id] },
			{ ids: [a.id], as: "gone" },
			{ ids: [a.id], as: "kept", owner: "other" },
		]) {
			const refused = await app.request("/acts/settle", "POST", wrong);
			expect(refused.status).toBe(400);
		}
		expect(await settled("kept", [a.id])).toEqual(["kept"]);
		await quiet();
		expect(await it.now(id)).toEqual(before);
		for (const each of [page, second, other]) each.close();
	});

	test("acts of one moment come once each, page after page", async () => {
		const place = `web:agent.${crypto.randomUUID()}`;
		const id = await it.note("start");
		const ids: string[] = [];
		for (let n = 0; n < 7; n++) {
			const act = by(n === 6 ? null : place);
			await it.revise(id, { append: `line ${n}` }, act);
			ids.push(act.id);
		}
		const [first, ...rest] = ids as [string, ...string[]];
		const last = rest.pop() as string;
		await app.sql`UPDATE web_pocket_acts SET at='2026-01-02T03:04:05.678901Z'
			WHERE id=ANY(${app.sql.array(rest, "UUID")})`;
		const read = async (query: string) => {
			const seen: string[] = [];
			let next: string | null = null;
			do {
				const cursor: string = next
					? `&cursor=${encodeURIComponent(next)}`
					: "";
				const page = await it.page(`${query}&limit=2${cursor}`);
				expect(page.acts.length).toBeLessThanOrEqual(2);
				seen.push(...page.acts.map((act) => act.id));
				next = page.next;
			} while (next);
			return seen;
		};
		const same = rest.sort().reverse();
		expect(await read(`place=${place}`)).toEqual([first, ...same]);
		expect(await read(`note=${id}`)).toEqual([last, first, ...same]);
		expect(await read(`note=${id}&place=main`)).toEqual([last]);
		expect((await it.acts("place=main")).map((act) => act.id)).toContain(last);
		for (const wrong of [
			"",
			"place=",
			"note=1",
			`place=${place}&limit=0`,
			`place=${place}&limit=101`,
			`place=${place}&cursor=bad`,
		])
			expect((await app.request(`/acts?${wrong}`)).status).toBe(400);
		for (const [method, path] of [
			["POST", "/acts"],
			["PUT", "/acts"],
			["DELETE", `/acts/${last}`],
			["POST", `/acts/${last}`],
			["POST", "/acts/archive"],
			["GET", `/acts/${last}/more`],
		] as const)
			expect([
				path,
				(await app.request(path, method, method === "GET" ? undefined : {}))
					.status,
			]).toEqual([path, 404]);
	});

	test("a knight's change moves the suggestions and is told to the one that reads along", async () => {
		const id = await it.note("zero\none\ntwo");
		const { team, owner } = it.scope;
		const invite = crypto.randomUUID();
		await app.sql`INSERT INTO web_pocket_knights (team_id, owner_id, note_id, invite, agent, born)
			VALUES (${team},${owner},${id},${invite},'guide','then')`;
		for (const [place, text] of ["zero", "one", "two"].entries())
			await app.sql`INSERT INTO web_pocket_suggestions
				(team_id, owner_id, id, note_id, invite, place, old_text, new_text, reason)
				VALUES (${team},${owner},${crypto.randomUUID()},${id},${invite},${place},${text},'better','so')`;
		const edits = [{ old: "zero", new: "0\nhalf" }];
		await it.revise(id, { version: 1, edits });
		const rows =
			await app.sql`SELECT place, old_text AS text FROM web_pocket_suggestions
			WHERE note_id=${id} ORDER BY place`;
		expect([...rows]).toEqual([
			{ place: 2, text: "one" },
			{ place: 3, text: "two" },
		]);
		const changed = ["changed", [id], true];
		expect(it.told.splice(0)).toEqual([["reworded", id], changed]);
		await it.revise(id, { pinned: true });
		expect(it.told.splice(0)).toEqual([changed]);
		const { notebook, scope } = it;
		await notebook.save(scope, allowed, id, { kind: "archive" }, by());
		expect(it.told.splice(0)).toEqual([["shut", id], changed]);
	});

	test("the host's own reading of a notebook ends with the check, in its transaction", async () => {
		const mark = `mark${crypto.randomUUID().slice(0, 8)}`;
		const id = await it.note(`before ${mark} after`);
		await (deskOf(app, "other").note(mark) as Promise<string>);
		const { notebook, scope } = it;
		const asked = input.pageOf({ q: mark.toUpperCase(), limit: 5 });
		const { rows, next } = await notebook.search(scope, allowed, asked);
		expect(rows.map((row) => row.id)).toEqual([id]);
		expect(next).toBeNull();
		expect(await notebook.read(scope, allowed, id)).toMatchObject({
			version: 1,
			body: `before ${mark} after`,
		});
		const refuse: Check = async (tx) => {
			await tx`SELECT 1`;
			throw new Error("stopped");
		};
		for (const read of [
			() => notebook.search(scope, refuse, asked),
			() => notebook.read(scope, refuse, id),
		])
			await expect(read()).rejects.toThrow("stopped");
		for (const wrong of [
			{ limit: 0 },
			{ limit: 1.5 },
			{ order: "size" },
			{ cursor: "bad" },
			{ q: "\0" },
		])
			expect(() => input.pageOf(wrong)).toThrow();
	});
});

describeDb("a team that changes its id", () => {
	test("keeps what knights did with its notes, boot after boot", async () => {
		const [from, team] = [crypto.randomUUID(), crypto.randomUUID()];
		const old = await pocketHost(true, false, [], { team: from });
		let act: PocketActChange;
		try {
			const it = deskOf(old);
			const by1 = by();
			await it.revise(await it.note("one"), { append: "two" }, by1);
			await it.settle([by1.id], "kept");
			act = await it.change(by1.id);
		} finally {
			await old.stop();
		}
		expect(act).toMatchObject({ settled: "kept", after: { body: "one\ntwo" } });
		for (let boot = 0; boot < 2; boot++) {
			const app = await pocketHost(true, false, [], {
				team,
				formerIds: [from],
			});
			try {
				const it = deskOf(app);
				expect(await it.change(act.id)).toEqual(act);
				expect(await it.actsOf(act.note)).toHaveLength(1);
				expect((await it.now(act.note)).changedBy).toBe("scout");
			} finally {
				await app.stop();
			}
		}
	}, 30_000);
});
