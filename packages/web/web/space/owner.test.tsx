// What an owner does with a Space as a whole, and what the one he shares it with has on his page:
// the sheets and the page itself over the real routes and a real database.
import {
	afterAll,
	afterEach,
	beforeAll,
	type describe,
	expect,
	test,
} from "bun:test";
import { ActionMenuHost } from "../components/action-menu.tsx";
import type { SpaceServer } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

interface RealHost {
	id: string;
	owner: string;
	answer(path: string, init?: RequestInit, who?: string): Promise<Response>;
	stop(): Promise<void>;
}
// By name and not as an import the types follow: the server's sources are not checked as a browser's.
const SERVER: string = "../../src/testing/space-page-host.ts";
const { describeDb, spacePageHost } = (await import(SERVER)) as {
	describeDb: typeof describe;
	spacePageHost(): Promise<RealHost>;
};

describeDb("a Space as a whole, on the page", () => {
	const real = globalThis.fetch;
	/** What the host answers with: the DOM of the page puts classes of its own in their place. */
	const native = {
		Response,
		Request,
		Headers,
		ReadableStream,
		AbortController,
		AbortSignal,
		URL,
	};
	let host: RealHost;
	let f: SpacePageFixture;
	/** What the page asked for since it was opened, but for reads. */
	let sent: string[] = [];
	/** The next write is done, and its answer lost on the way back. */
	let lose = false;
	/** Stands in the next answer to a write in place of what the host said there. */
	let standing: object | undefined;
	let resting: "disabled" | "login" | undefined;
	beforeAll(async () => {
		host = await spacePageHost();
		f = await spacePage();
		Object.assign(globalThis, native);
		// The host's own client asks through the same `fetch`, by its whole address.
		const page = globalThis.fetch;
		globalThis.fetch = ((input: string, init?: RequestInit) =>
			(String(input).startsWith("api/") ? page : real)(
				input,
				init,
			)) as typeof fetch;
	}, 30_000);
	afterEach(() => f.reset());
	afterAll(async () => {
		await f?.close();
		globalThis.fetch = real;
		await host?.stop();
	});

	/** The person it is shared with; the database may know people of other hosts, too. */
	const other = async () => {
		const { people } = (await (
			await host.answer(`api/spaces/${host.id}/shares`)
		).json()) as { people: { id: string; name: string }[] };
		const one = people.find(({ name }) => name === "member");
		if (!one) throw new Error("the member never signed in here");
		return one;
	};
	const as = async (who: "owner" | "member", at: string | null = host.id) => {
		sent = [];
		const server = {
			async answer(path: string, query: URLSearchParams, init?: RequestInit) {
				const response = await host.answer(
					path + (query.size ? `?${query}` : ""),
					init,
					who,
				);
				if (resting && path.endsWith("/shares")) {
					const person = await other();
					return Response.json({
						people: [{ id: person.id, name: person.name, resting }],
					});
				}
				if ((init?.method ?? "GET") !== "GET") {
					sent.push(`${init?.method} ${path.split(host.id)[1]}`);
					if (lose) {
						lose = false;
						throw new TypeError("the answer was lost");
					}
					if (standing) {
						const said = {
							...((await response.json()) as object),
							...standing,
						};
						standing = undefined;
						return Response.json(said);
					}
				}
				return response;
			},
		};
		window.location.hash = at ? `#/space/${at}` : "#/space";
		const { id } = await other();
		await f.open(
			server as unknown as SpaceServer,
			who === "owner" ? host.owner : id,
		);
		await f.show(at, <ActionMenuHost />);
		if (at) await f.until(() => f.find(".space-tabs"), "the Space");
	};
	const says = (text: string, where = () => f.text()) =>
		f.until(() => where().includes(text), text);
	const toast = () => f.find(".toaster")?.textContent ?? "";
	const sheet = () => f.find("dialog[open]")?.textContent ?? "";
	const press = (name: string, scope = "dialog[open]") =>
		f.page.click(f.button(name, scope));
	/** What he does on another device meanwhile. */
	const elsewhere = async (path: string, method = "POST") => {
		const answer = await host.answer(`api/spaces/${host.id}/${path}`, {
			method,
			body: JSON.stringify({ requestId: crypto.randomUUID() }),
		});
		expect(answer.status).toBe(200);
	};
	const undo = () => f.find(".toaster .toast-action");
	/** The notice of a share: who sees the Space, and nothing else. */
	const isSeen = (name: string) => says(`You and ${name} see it now`, toast);
	const isAlone = () => says("Only you see it now", toast);
	const choose = async (name: string) => {
		await press("More", ".space-head");
		await f.until(() => document.querySelector('[role="menuitem"]'), "menu");
		const item = [...document.querySelectorAll('[role="menuitem"]')].find(
			(one) => one.textContent === name,
		);
		await f.page.click(item ?? null);
	};
	test("he is told what the other one may do before he shares it; each step has its undo", async () => {
		await as("owner");
		const { name } = await other();
		await choose("Who sees it");
		await says("Only you see it now", sheet);
		await says(name, sheet);
		expect(sheet()).not.toContain("Pages you add later are seen too.");
		await press(name);
		expect(sheet()).toContain(
			`${name} sees every page and can add an entry, but cannot ask a knight, or change a schedule or this Space. Pages you add later are seen too.`,
		);
		expect(sent).toEqual([]);
		await press(`Share with ${name}`);
		await isSeen(name);
		await says(`You and ${name} see it`);
		await press("Undo", ".toaster");
		await isAlone();
		await says("Only you see it");
		expect(sent.map((one) => one.split("/")[0])).toEqual(["PUT ", "DELETE "]);
	});

	test("the other one sees the Space, may only add to it, and has nothing of it left once it is stopped", async () => {
		await as("owner");
		const { id, name } = await other();
		await choose("Who sees it");
		await says(name, sheet);
		await press(name);
		await press(`Share with ${name}`);
		await isSeen(name);

		await as("member");
		expect(f.find('.space-head [aria-label="More"]')).toBeNull();
		expect(f.find("[data-helper-door]")).toBeNull();
		expect(f.find(".space-name")?.textContent).toMatch(
			/Shared by .+\. You can add an entry\./,
		);
		expect(f.find('[data-el="entry"]')?.textContent).toMatch(
			/Once it is recorded, only .+ can change it\./,
		);
		for (const el of ["recovery", "ask_health"])
			expect(f.find(`[data-el="${el}"] button`)).toBeNull();
		await f.type('[data-el="entry"] [name="sys"]', "123");
		await f.type('[data-el="entry"] [name="dia"]', "77");
		await press("Save it", '[data-el="entry"]');
		await f.until(() => toast() !== "", "recorded");
		const recorded = toast();
		expect(f.find(".toaster .toast-action")).toBeNull();
		expect(sent).toEqual(["POST /records"]);
		await f.type('[data-el="entry"] [name="note"]', "half a thought");

		const stopped = await host.answer(
			`api/spaces/${host.id}/shares/${encodeURIComponent(id)}`,
			{
				method: "DELETE",
				body: JSON.stringify({ requestId: crypto.randomUUID() }),
			},
		);
		expect(stopped.status).toBe(200);
		await f.page.act(() => f.book.space(host.id).load());
		await says("This Space is not shared with you now.");
		expect(f.find("[data-el]")).toBeNull();
		// The notice of his own entry is all that may still be fading.
		expect(f.find(".space-room")?.textContent).not.toContain("123/77");
		expect(recorded).toContain("Recorded 123/77");
	});

	test("a shared person asking again hears what was saved", async () => {
		const { id } = await other();
		const path = `shares/${encodeURIComponent(id)}`;
		await elsewhere(path, "PUT");
		try {
			await as("member");
			await f.type('[data-el="entry"] [name="sys"]', "124");
			await f.type('[data-el="entry"] [name="dia"]', "80");
			lose = true;
			await press("Save it", '[data-el="entry"]');
			await says("Not sure whether it was saved");
			await press("Ask again", '[data-el="entry"]');
			await says("only once", toast);
			expect(toast()).toContain("124/80");
			expect(sent).toEqual(["POST /records", "POST /records"]);
		} finally {
			await elsewhere(path, "DELETE");
		}
	});
	test("the owner looks at it as the other one, and nothing he does there is kept", async () => {
		await as("owner");
		const { name } = await other();
		await choose("Who sees it");
		await says(name, sheet);
		await press(name);
		await press(`Share with ${name}`);
		await isSeen(name);
		await choose("Who sees it");
		await says("Sees it, and can add an entry", sheet);
		sent = [];
		await press(`As ${name} sees it`);
		await f.until(
			() => f.find(".space-seen") && f.find('[data-el="entry"]'),
			"the other's page",
		);
		expect(f.find(".space-seen")?.textContent).toContain(`As ${name} sees it`);
		expect(f.find('.space-head [aria-label="More"]')).toBeNull();
		await f.type('[data-el="entry"] [name="sys"]', "199");
		await f.type('[data-el="entry"] [name="dia"]', "99");
		await press("Save it", '[data-el="entry"]');
		await says("This is a preview. Nothing is recorded.", toast);
		const preview = toast();
		expect(sent).toEqual([]);
		await press("Back to mine", ".space-seen");
		await f.until(() => f.find('.space-head [aria-label="More"]'), "his own");
		expect(
			f.find<HTMLInputElement>('[data-el="entry"] [name="sys"]')?.value,
		).toBe("");
		expect(f.book.unsaved()).toBe(0);

		await choose("Who sees it");
		await says("Sees it, and can add an entry", sheet);
		await press(`Stop sharing with ${name}`);
		await isAlone();
		expect(preview).toContain("199/99");
	});

	for (const [reason, words] of [
		["disabled", "Can't see it now: the account is disabled"],
		["login", "Can't see it now: unable to sign in"],
	] as const)
		test(`the owner can stop a ${reason} grant without previewing it`, async () => {
			await as("owner");
			const { id, name } = await other();
			await elsewhere(`shares/${encodeURIComponent(id)}`, "PUT");
			resting = reason;
			try {
				await choose("Who sees it");
				await f.until(
					() => f.find(`dialog [aria-label="Stop sharing with ${name}"]`),
					"the grant",
				);
				expect(sheet()).toContain(words);
				expect(sheet()).toContain("Only you see it now");
				expect(f.find(`dialog [aria-label="As ${name} sees it"]`)).toBeNull();
				await press(`Stop sharing with ${name}`);
				await isAlone();
				expect(sent).toEqual([`DELETE /shares/${encodeURIComponent(id)}`]);
			} finally {
				resting = undefined;
				await elsewhere(`shares/${encodeURIComponent(id)}`, "DELETE");
			}
		});
	test("another name, and back to the one before", async () => {
		await as("owner");
		const before = f.find(".space-name h1")?.textContent ?? "";
		const name = () => f.find(".space-name h1")?.textContent;
		await choose("Rename");
		await f.type('dialog[open] [name="space-name"]', "x".repeat(200));
		expect(sheet()).toContain("A name has at most");
		await f.type('dialog[open] [name="space-name"]', "  Morning log ");
		await press("Save the name");
		await f.until(() => name() === "Morning log", "the new name");
		await press("Undo", ".toaster");
		await f.until(() => name() === before, "the old name");
	});

	test("archived he is back at the shelf, and the undo brings it back; an answer that was lost is asked for again", async () => {
		await as("owner");
		lose = true;
		await choose("Archive");
		await says("Not sure whether that went through.", toast);
		await press("Ask again", ".toaster");
		await says("Archived “", toast);
		expect(window.location.hash).toBe("#/space");
		expect(sent).toEqual(["POST /archive", "POST /archive"]);
		await f.until(() => f.book.cards?.length === 0, "off the shelf");
		await press("Undo", ".toaster");
		await says("is back. Only you see it now", toast);
		await f.until(() => f.book.cards?.length === 1, "on the shelf");
	});

	test("asked for again, he is told how it stands by then, and offered no undo of what does not stand", async () => {
		await as("owner");
		const { id, name } = await other();
		lose = true;
		await choose("Who sees it");
		await says(name, sheet);
		await press(name);
		await press(`Share with ${name}`);
		await says("Not sure whether that went through.", toast);
		await elsewhere(`shares/${encodeURIComponent(id)}`, "DELETE");
		await press("Ask again", ".toaster");
		await isAlone();
		expect(undo()).toBeNull();

		await as("owner");
		lose = true;
		await choose("Archive");
		await says("Not sure whether that went through.", toast);
		await elsewhere("restore");
		await press("Ask again", ".toaster");
		await says("is back. Only you see it now", toast);
		expect(toast()).not.toContain("Archived");
		expect(undo()).toBeNull();
		expect(window.location.hash).toBe(`#/space/${host.id}`);
	});

	test("the notice names the schedules that stand still or go on, and no more than those", async () => {
		await as("owner");
		standing = { paused: ["Evening look"], going: ["Morning look"] };
		await choose("Archive");
		await says(
			"”. Paused: Evening look. This still runs by itself: Morning look. Only you see it now",
			toast,
		);
		standing = { paused: ["Weekly look", "Late look"] };
		await press("Undo", ".toaster");
		await says(
			"is back. Still paused: Weekly look, Late look. Only you see it now",
			toast,
		);
	});

	test("the undo of a share goes when the Space is archived; the undo of that tells who sees it", async () => {
		await as("owner");
		const { id, name } = await other();
		const undos = () =>
			[...f.page.container.querySelectorAll(".toaster .toast-action")].length;
		await choose("Who sees it");
		await says(name, sheet);
		await press(name);
		await press(`Share with ${name}`);
		await isSeen(name);
		expect(undos()).toBe(1);
		await choose("Archive");
		await says("Archived “", toast);
		expect(toast()).not.toContain(`${name} see it now`);
		expect(undos()).toBe(1);
		// On another device he stops it all the same.
		const stopped = await host.answer(
			`api/spaces/${host.id}/shares/${encodeURIComponent(id)}`,
			{
				method: "DELETE",
				body: JSON.stringify({ requestId: crypto.randomUUID() }),
			},
		);
		expect(stopped.status).toBe(200);
		await press("Undo", ".toaster");
		await says("is back. Only you see it now", toast);
		await f.until(() => f.book.cards?.length === 1, "on the shelf");
	});

	test("it goes as well when the Space was archived somewhere else", async () => {
		await as("owner");
		const { name } = await other();
		await choose("Who sees it");
		await says(name, sheet);
		await press(name);
		await press(`Share with ${name}`);
		await isSeen(name);
		const requestId = crypto.randomUUID();
		const ask = (path: string, body: object) =>
			host.answer(`api/spaces/${host.id}/${path}`, {
				method: "POST",
				body: JSON.stringify(body),
			});
		expect((await ask("archive", { requestId })).status).toBe(200);
		await f.page.act(() => f.book.load());
		expect(toast()).not.toContain(`${name} see it now`);
		expect(
			(await ask("restore", { requestId: crypto.randomUUID() })).status,
		).toBe(200);
	});

	test("later on it is put back from the list of the archived ones", async () => {
		await as("owner");
		await choose("Archive");
		await says("Archived “", toast);
		await as("owner", null);
		await press("1 archived", ".space-shelf");
		await f.until(() => f.find(".space-put-away button"), "the list");
		await press("Put it back");
		await says("is back", toast);
		await f.until(() => f.book.cards?.length === 1, "on the shelf");
	});
});
