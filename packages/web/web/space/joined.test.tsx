// The whole of a Space over a real host: the Builder makes it of one sentence, it is live, and the
// page presses what it was given: a source's numbers, a button that starts a task, and a schedule.
import {
	afterAll,
	beforeAll,
	type describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConfigView, SpaceView } from "../../src/api-types.ts";
import { ConfigContext } from "../lib/config.ts";
import { SpacesBook } from "./book.ts";
import type { OpenSpace } from "./open-space.ts";
import { PageBody } from "./page-body.tsx";
import { OpenSpaceContext } from "./space-context.ts";

interface RealHost {
	owner: string;
	asked: { ownerId: string }[];
	turns(): (string | undefined)[];
	paused(): Promise<boolean>;
	made(): Promise<string>;
	share(space: string): Promise<void>;
	request(
		path: string,
		method?: string,
		body?: unknown,
		who?: string,
		headers?: Record<string, string>,
	): Promise<Response>;
	stop(): Promise<void>;
}
// By name and not as an import the types follow: the server's sources are not checked as a browser's.
const SERVER: string = "../../src/testing/joined-host.ts";
const { describeDb, joinedHost } = (await import(SERVER)) as {
	describeDb: typeof describe;
	joinedHost(): Promise<RealHost>;
};

const config: ConfigView = { title: "App", panes: [], timeZone: "UTC" };
/** The first page of a Space as it is drawn, and what can be pressed on it, by the part it stands in. */
function drawn(space: OpenSpace) {
	const { view, page } = space;
	if (!view || !page) throw new Error("nothing to draw");
	const html = renderToStaticMarkup(
		<ConfigContext.Provider value={config}>
			<OpenSpaceContext.Provider value={space}>
				<PageBody space={space} def={view.def} page={page.id} />
			</OpenSpaceContext.Provider>
		</ConfigContext.Provider>,
	);
	const parts = html.split(/(?=<section [^>]*data-el=)/).slice(1);
	return Object.fromEntries(
		parts.map((part) => [
			/data-el="([^"]+)"/.exec(part)?.[1] ?? "",
			{
				text: part.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
				controls: (part.match(/<button(?![^>]*disabled)/g) ?? []).length,
			},
		]),
	);
}

describeDb("a Space from one sentence to its presses", () => {
	let host: RealHost;
	let book: SpacesBook;
	let fetcher: { mockRestore(): void };
	/** Who asks, and as what the page is told he sees it. */
	let shared = false;

	beforeAll(async () => {
		host = await joinedHost();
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
			if (!shared || !/^api\/spaces\/[^/]+$/.test(path)) return response;
			const view = (await response.json()) as SpaceView;
			return Response.json({ ...view, by: "Owner" });
		}) as typeof fetch);
		book = new SpacesBook({ owner: host.owner });
	}, 30_000);
	afterAll(async () => {
		book?.close();
		fetcher?.mockRestore();
		await host?.stop();
	});

	const reads = async (space: OpenSpace, what: () => unknown) => {
		const end = Date.now() + 8000;
		for (;;) {
			await space.load();
			if (what()) return;
			if (Date.now() > end) throw new Error(JSON.stringify(drawn(space)));
			await Bun.sleep(25);
		}
	};

	test("what the Builder was told of can be pressed by its owner, and by nobody else", async () => {
		const id = await host.made();
		const space = book.space(id);
		// It is opened for the first time, so the watch is asked.
		await reads(space, () => space.sources.watch?.at);
		expect(host.asked).toHaveLength(1);
		expect(space.answers.sleep_last?.value).toBe(401);
		expect(space.view?.knights).toEqual({ health: "Nurse" });
		expect(drawn(space)).toMatchObject({
			nums: { text: expect.stringContaining("6 h 41 min"), controls: 1 },
			ask_health: { controls: 1 },
			recovery: { controls: 2 },
		});

		await space.presses.press("nums");
		expect(space.presses.of("nums")).toBeUndefined();
		await reads(space, () => space.answers.sleep_last?.value === 402);
		expect(host.asked.map(({ ownerId }) => ownerId)).toEqual([
			host.owner,
			host.owner,
		]);

		await space.presses.press("ask_health");
		expect(space.presses.of("ask_health")).toBeUndefined();
		await reads(space, () => space.view?.runs?.ask_health?.state === "done");
		expect(host.turns()).toEqual(["health"]);
		expect(drawn(space).ask_health?.text).toContain("Done.");

		await space.presses.press("recovery", "pause");
		expect(await host.paused()).toBe(true);
		await space.presses.press("recovery", "resume");
		expect(await host.paused()).toBe(false);
		await space.presses.press("recovery", "run");
		expect(space.presses.of("recovery")).toBeUndefined();
		const [schedule] = Object.values(space.view?.schedules ?? {});
		expect(schedule).toMatchObject({ title: "Morning look" });
		expect(["waiting", "running"]).toContain(schedule?.asked ?? "");

		// A person it is shared with: the server knows of no Space for them yet, and the page that
		// shows one to somebody else has nothing of this to press.
		await host.share(id);
		const before = [host.asked.length, host.turns().length];
		for (const who of ["other", "member"]) {
			const ask = async (path: string, body?: object) =>
				(await host.request(path, body ? "POST" : "GET", body, who)).status;
			expect(await ask(`/${id}`)).toBe(404);
			for (const press of [
				{ el: "nums" },
				{ el: "ask_health" },
				{ el: "recovery", act: "pause" },
				{ el: "recovery", act: "run" },
			]) {
				const requestId = crypto.randomUUID();
				expect(
					await ask(`/${id}/press`, { requestId, version: 1, ...press }),
				).toBe(404);
			}
			expect(await ask(`/${id}/versions`)).toBe(404);
			expect(await ask(`/talk?space=${id}`)).toBe(404);
		}
		expect([host.asked.length, host.turns().length]).toEqual(before);
		expect(await host.paused()).toBe(false);
		shared = true;
		await space.load();
		expect(space.owner).toBe(false);
		expect(drawn(space)).toMatchObject({
			nums: { controls: 0 },
			ask_health: { controls: 0 },
			recovery: { controls: 0 },
		});
	}, 40_000);
});
