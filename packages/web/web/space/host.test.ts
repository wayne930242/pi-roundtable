// The page's own reader and writer of Spaces against the real routes and a real database, so what
// `space-fixture.ts` answers is not the only thing they were ever tried on.
import {
	afterAll,
	beforeAll,
	type describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { health } from "../../src/space/example/health.ts";
import { SpacesBook } from "./book.ts";

interface RealHost {
	id: string;
	owner: string;
	answer(path: string, init?: RequestInit): Promise<Response>;
	stop(): Promise<void>;
}
// By name and not as an import the types follow: the server's sources are not checked as a browser's.
const SERVER: string = "../../src/testing/space-page-host.ts";
const { describeDb, spacePageHost } = (await import(SERVER)) as {
	describeDb: typeof describe;
	spacePageHost(): Promise<RealHost>;
};

describeDb("the page's book over a real host", () => {
	let host: RealHost;
	let id: string;
	let book: SpacesBook;
	let fetcher: { mockRestore(): void };
	/** Requests whose answer is dropped on its way back. */
	let lose = 0;

	beforeAll(async () => {
		host = await spacePageHost();
		id = host.id;
		const real = globalThis.fetch;
		fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			// The host's own client asks through the same `fetch`, by its whole address.
			if (!String(input).startsWith("api/")) return real(input, init);
			const response = await host.answer(String(input), init);
			if (init?.method !== "GET" && lose > 0) {
				lose -= 1;
				throw new TypeError("the answer was lost");
			}
			return response;
		}) as typeof fetch);
		book = new SpacesBook({ owner: host.owner });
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
