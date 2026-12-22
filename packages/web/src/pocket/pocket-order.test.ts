import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { PocketNote } from "../api-types.ts";
import { pocketHost } from "../testing/pocket-host.ts";

describeDb("the orders of the notebook", () => {
	let app: Awaited<ReturnType<typeof pocketHost>>;
	beforeAll(async () => {
		app = await pocketHost();
	});
	afterAll(async () => app?.stop());

	/** Notes only this test finds: `query` searches for a word that stands in a block of each. */
	const shelf = () => {
		const mark = `mark${crypto.randomUUID().slice(0, 8)}`;
		const path = (order: string, rest = "") =>
			`?q=${mark}${order && `&order=${order}`}${rest}`;
		return {
			path,
			put: (id: string, title: string, body = "", pinned = false) =>
				app.put(id, {
					title,
					body: `${body}\n\`\`\`\n${mark}\n\`\`\``,
					pinned,
				}),
			/** Every page in turn, a few notes at a time. */
			async read(order: string, limit = 2) {
				const ids: string[] = [];
				let next: string | null = null;
				do {
					const cursor: string = next
						? `&cursor=${encodeURIComponent(next)}`
						: "";
					const page = await app.page(path(order, `&limit=${limit}${cursor}`));
					ids.push(...page.notes.map((note) => note.id));
					next = page.next;
				} while (next);
				return ids;
			},
		};
	};
	const ids = (count: number) =>
		Array.from({ length: count }, (): string => crypto.randomUUID()).sort();
	const patch = async (note: PocketNote, fields: object) => {
		const answer = await app.request(`/${note.id}`, "PATCH", {
			version: note.version,
			...fields,
		});
		expect(answer.status).toBe(200);
		return (await answer.json()) as PocketNote;
	};

	test("by creation the newest come first, page after page, and an edit moves none", async () => {
		const { put, read } = shelf();
		const [a, b, c, d, e] = ids(5) as [string, string, string, string, string];
		const first = await put(c, "One");
		for (const id of [a, e, b]) await put(id, "More");
		await put(d, "Pinned", "", true);
		await patch(first, { title: "One, again" });
		expect(await read("edited")).toEqual([d, c, b, e, a]);
		expect(await read("created")).toEqual([d, b, e, a, c]);
	});

	test("by title the first words of the card count, in any case and markup, and equal ones go by id", async () => {
		const { put, read } = shelf();
		const all = ids(14);
		const at = (n: number) => all[n] as string;
		// Written in another order than they are read in.
		await put(at(5), "\u7b46\u8a18");
		await put(at(9), "𠀀");
		await put(at(1), "\u6a19\u984c", "apple");
		await put(at(13), "", "- [ ] cherry\n- [x] apple");
		await put(at(0), "  ", "> [!NOTE]\n---\n## **Date** of it");
		await put(at(7), "APPLE");
		await put(at(3), "apple");
		await put(at(4), " Apple ");
		await put(at(12), "10 apples");
		await put(at(2), "ｆｉｇ"); // full-width "fig"
		await put(at(8), "Zebra", "", true);
		await put(at(10), "Banana");
		await put(at(11), "");
		await put(at(6), "yak", "", true);
		expect(await read("title")).toEqual(
			[6, 8, 11, 12, 3, 4, 7, 10, 13, 0, 2, 1, 5, 9].map(at),
		);
	});

	test("a saved change moves a note by title only when its first words changed", async () => {
		const { put, read } = shelf();
		const [a, b, c] = ids(3) as [string, string, string];
		await put(a, "", "Ant");
		const bee = await put(b, "", "Bee");
		await put(c, "", "Cow");
		const more = await patch(bee, { body: `${bee.body}\nAardvark` });
		expect(await read("title")).toEqual([a, b, c]);
		const dog = await patch(more, { body: more.body.replace("Bee", "Dog") });
		expect(await read("title")).toEqual([a, c, b]);
		const named = await patch(dog, { title: "Aardvark" });
		expect(await read("title")).toEqual([b, a, c]);
		await app.post(`${named.id}/archive`);
		const restored = await app.post(`${named.id}/restore`);
		expect(await read("title")).toEqual([b, a, c]);
		await patch(restored, { title: "" });
		expect(await read("title")).toEqual([a, c, b]);
	});

	test("without an order all is as it was, and an unknown one or a cursor of another is refused", async () => {
		const { put, path } = shelf();
		for (const id of ids(3)) await put(id, "Same");
		const plain = await app.page(path("", "&limit=1"));
		expect(plain.next).toMatch(/^0\.\d{4}-\d\d-\d\dT[\d:.]+Z\.[0-9a-f-]{36}$/);
		const cursors: Record<string, string> = {};
		for (const order of ["edited", "created", "title"]) {
			const { next, notes } = await app.page(path(order, "&limit=1"));
			if (order === "edited") expect({ next, notes }).toEqual(plain);
			cursors[order] = next ?? "";
		}
		const status = async (order: string, cursor = "") =>
			(await app.request(path(order, `&cursor=${encodeURIComponent(cursor)}`)))
				.status;
		for (const order of ["", "edited", "created", "title"])
			for (const [from, cursor] of Object.entries(cursors))
				expect([order, from, await status(order, cursor)]).toEqual([
					order,
					from,
					(order || "edited") === from ? 200 : 400,
				]);
		for (const order of ["newest", "Title", "toString"])
			expect((await app.request(`?order=${order}`)).status).toBe(400);
		expect((await app.request("?order=")).status).toBe(400);
		const [mark, pinned, , id] = (cursors.title ?? "").split(".");
		for (const bad of ["%%", "gA", "AA", "YQ=="]) {
			const cursor = [mark, pinned, bad, id].join(".");
			expect([bad, await status("title", cursor)]).toEqual([bad, 400]);
		}
	});

	test("the database and the page sort any titles alike", async () => {
		const { comparePlaces, titleKey } = await import("./order.ts");
		let seed = 11;
		const random = (below: number) => {
			seed = (seed * 48_271) % 2_147_483_647;
			return seed % below;
		};
		// Capitals, accents both ways, a ligature, signs above the surrogates and beyond them.
		const signs = [
			..."aAbZz09 _-.~",
			..."\u00e9\u00c9\u0130\u00df\ufb01\uff21\u3042\u4e00\u9fff",
			"e\u0301",
			"\ue000",
			"\uffee",
			"\u{1f4a1}",
			"\u{20000}",
		];
		const places = ids(400).map((id) => ({
			id,
			pinned: random(9) === 0,
			key: titleKey({
				title: Array.from(
					{ length: random(5) },
					() => signs[random(signs.length)],
				).join(""),
				body: "",
			}),
		}));
		const { sql } = app;
		const rows: { id: string }[] =
			await sql`SELECT n.id::text FROM jsonb_to_recordset(${JSON.stringify(places)}::text::jsonb) AS n(id uuid, pinned boolean, key text)
			ORDER BY pinned DESC, key COLLATE "C", n.id`;
		expect(places.sort(comparePlaces("title")).map(({ id }) => id)).toEqual(
			rows.map(({ id }) => id),
		);
		// A key is short, however long the first line is, and cuts no sign in two.
		const long = titleKey({ title: "", body: "💡".repeat(9000) });
		expect(long.isWellFormed()).toBe(true);
		expect(Buffer.byteLength(long)).toBeLessThan(1000);
	});
});
