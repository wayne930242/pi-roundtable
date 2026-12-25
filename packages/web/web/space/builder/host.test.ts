// The page's own side of the talk against the real Builder, its routes and a real database, so that
// `builder-fixture.ts` is not the only server it was ever tried on. The model is the test.
import {
	afterAll,
	beforeAll,
	type describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { SpacesBook } from "../book.ts";
import type { Talk } from "./talk.ts";

interface RealHost {
	request(
		path: string,
		method?: string,
		body?: unknown,
		who?: string,
		headers?: Record<string, string>,
	): Promise<Response>;
	model: { next(): Promise<{ answer(text: string): void }> };
	stop(): Promise<void>;
}
// By name and not as an import the types follow: the server's sources are not checked as a browser's.
const SERVER: string = "../../../src/testing/builder-host.ts";
const TESTING: string = "../../../src/testing/space-page-host.ts";
const OWNER: string = "../../../src/testing/space-host.ts";
const { builderHost, answerFor, onePageMore, starter } = (await import(
	SERVER
)) as {
	builderHost(): Promise<RealHost>;
	answerFor(def: unknown): object;
	onePageMore(more?: object): object;
	starter: unknown;
};
const { describeDb } = (await import(TESTING)) as {
	describeDb: typeof describe;
};
const { OWNER: owner } = (await import(OWNER)) as { OWNER: string };

describeDb("the page's talk with a real Builder", () => {
	let host: RealHost;
	let book: SpacesBook;
	let fetcher: { mockRestore(): void };
	/** Writes whose answer is dropped on its way back. */
	let lose = 0;

	beforeAll(async () => {
		host = await builderHost();
		const real = globalThis.fetch;
		fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
			input: RequestInfo | URL,
			init?: RequestInit,
		) => {
			const path = String(input);
			// The host's own client asks through the same `fetch`, by its whole address.
			if (!path.startsWith("api/spaces")) return real(input, init);
			const response = await host.request(
				path.slice("api/spaces".length),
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
		book = new SpacesBook({ owner });
	}, 30_000);
	afterAll(async () => {
		book?.close();
		fetcher?.mockRestore();
		await host?.stop();
	});

	const last = (talk: Talk) =>
		talk.turns.findLast(({ kind }) => kind === "plan");
	const until = async (talk: Talk, state: string) => {
		const end = Date.now() + 8000;
		for (;;) {
			await talk.load();
			const plan = last(talk);
			if (plan?.kind === "plan" && plan.state === state) return plan;
			if (Date.now() > end)
				throw new Error(`${state}: ${JSON.stringify(talk.turns)}`);
			await Bun.sleep(25);
		}
	};

	test("a new Space, a change of it, and the way back, with answers lost on the way", async () => {
		const talk = book.talks.of(null);
		await talk.load();
		expect(book.talks.on).toBe(true);

		talk.write("Keep my blood pressure");
		lose = 1;
		await talk.send();
		(await host.model.next()).answer(JSON.stringify(answerFor(starter)));
		const drawn = await until(talk, "open");
		// The rows told that the words had arrived.
		expect(talk.text).toBe("");
		expect(talk.doubt).toBe(false);
		expect(talk.turns.filter(({ kind }) => kind === "me")).toHaveLength(1);
		expect(drawn.drawing?.svg).toStartWith("<svg");

		lose = 1;
		await talk.press(drawn.id, "build");
		await talk.press(drawn.id, "build");
		const made = await until(talk, "live");
		const space = made.live?.space ?? "";
		expect(talk.space).toBe(space);
		expect(book.talks.of(space)).toBe(talk);
		expect(book.talks.of(null)).not.toBe(talk);

		talk.write("A page for my weight");
		await talk.send();
		(await host.model.next()).answer(JSON.stringify(onePageMore()));
		const { id } = await until(talk, "open");
		await talk.press(id, "build");
		const { live } = await until(talk, "live");
		expect(live).toMatchObject({ before: 1, version: 2, page: "weight" });

		const open = book.space(space);
		await open.load();
		expect(open.view?.version).toBe(2);
		lose = 0;
		await book.talks.back(space, 1, 2, "Back");
		expect(open.view?.version).toBe(1);
		expect(open.view?.def.pages.some((page) => page.id === "weight")).toBe(
			false,
		);
	}, 40_000);

	test("“try again” on a page that has not heard of the drawing does not build it", async () => {
		const other = new SpacesBook({ owner });
		const [here, there] = [book.talks.of(null), other.talks.of(null)];
		await here.load();
		await there.load();
		here.write("Keep my blood pressure");
		await here.send();
		for (let n = 0; n < 3; n++) (await host.model.next()).answer("nonsense");
		const failed = await until(here, "failed");
		await until(there, "failed");
		await there.press(failed.id, "build");
		(await host.model.next()).answer(JSON.stringify(answerFor(starter)));
		await until(there, "open");
		expect(last(here)).toMatchObject({ state: "failed" });
		await here.press(failed.id, "build");
		expect(last(here)).toMatchObject({ state: "open", id: failed.id });
		expect(here.note?.text).toContain("Look again");
		await here.press(failed.id, "build");
		await until(here, "live");
		other.close();
	}, 40_000);
});
