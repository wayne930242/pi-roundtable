// The page's own reader and writer of Spaces against the real routes and a real database, so what
// `space-fixture.ts` answers is not the only thing they were ever tried on.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { health, healthHost } from "../../src/space/example/health.ts";
import {
	OWNER,
	type SpaceHost,
	spaceHost,
} from "../../src/testing/space-host.ts";
import {
	sampleRecords,
	seedRecords,
	seedSources,
	seedSpace,
} from "../../src/testing/space-seed.ts";
import { SpacesBook } from "./book.ts";

describeDb("the page's book over a real host", () => {
	let host: SpaceHost;
	let id: string;
	let book: SpacesBook;
	let fetcher: { mockRestore(): void };
	/** Requests whose answer is dropped on its way back. */
	let lose = 0;

	beforeAll(async () => {
		host = await spaceHost();
		const whose = { team: host.team, owner: OWNER };
		id = await seedSpace(host.sql, { ...whose, defs: [health] });
		await seedRecords(host.sql, { ...whose, space: id }, sampleRecords(health));
		await seedSources(host.sql, whose, healthHost.sources ?? {});
		const real = globalThis.fetch;
		fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			// The host's own client asks through the same `fetch`, by its whole address.
			if (!String(input).startsWith("api/")) return real(input, init);
			const response = await host.request(
				String(input).slice("api/spaces".length),
				init?.method,
				init?.body ? JSON.parse(String(init.body)) : undefined,
				"owner",
				init?.headers as Record<string, string>,
			);
			if (init?.method !== "GET" && lose > 0) {
				lose -= 1;
				throw new TypeError("the answer was lost");
			}
			return response;
		}) as typeof fetch);
		book = new SpacesBook({ owner: OWNER });
	}, 30_000);
	afterAll(async () => {
		book?.close();
		fetcher?.mockRestore();
		await host?.stop();
	});

	test("the shelf and the Space are read, and another number of days", async () => {
		await book.load();
		expect(book.cards?.map((card) => card.id)).toEqual([id]);
		const space = book.space(id);
		await space.load();
		expect(space.state).toBe("ready");
		expect(Object.keys(space.answers).sort()).toEqual(
			Object.keys(health.queries).sort(),
		);
		await space.look("sleep", "sleep_n", 30);
		expect(space.answerFor("sleep", "sleep_n")?.rows.length).toBeGreaterThan(0);
	});

	test("an entry whose answer was lost is one record, and is taken back and put back", async () => {
		const space = book.space(id);
		await space.load();
		const rows = async () => {
			await space.load();
			return space.answers.all_bp?.rows ?? [];
		};
		const before = (await rows()).length;
		const words = space.words("entry");
		words.write("bp", "sys", "121");
		words.write("bp", "dia", "78");
		lose = 1;
		expect(await words.save("bp")).toBeUndefined();
		expect(words.doubt).toBeDefined();
		const saved = await words.askAgain();
		expect(saved?.text).toBe("121/78");
		expect(await rows()).toHaveLength(before + 1);
		if (!saved) throw new Error("not saved");
		const gone = await space.send(space.touch("remove", saved));
		expect(gone.is).toBe("saved");
		expect(await rows()).toHaveLength(before);
		if (gone.is !== "saved") throw new Error("not removed");
		await space.send(space.touch("restore", gone.record));
		expect(await rows()).toHaveLength(before + 1);
	});
});
