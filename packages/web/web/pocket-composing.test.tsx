// A word being composed in a field of a note: it holds the note for as long as it is written, and is
// kept when its field leaves the page first.
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { PocketBook } from "./lib/pocket-book.ts";
import { deviceStorage, pocketServer, uuid } from "./pocket-fixture.ts";

let page: TestPage;
let book: PocketBook;
let fetcher: { mockRestore(): void };
let parts: Awaited<ReturnType<typeof load>>;
const N = uuid(1);
const load = async () => ({
	...(await import("./lib/pocket-live.ts")),
	...(await import("./components/pocket-body.tsx")),
	...(await import("./components/pocket-sheet.tsx")),
});
beforeAll(async () => {
	page = await openPage();
	parts = await load();
});
beforeEach(async () => {
	const server = pocketServer([{ title: "Plan", body: "One" }]);
	fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		return (
			(await server.answer(url.pathname.slice(1), url.searchParams, init)) ??
			Response.json({}, { status: 404 })
		);
	}) as typeof fetch);
	book = new PocketBook({ owner: "owner", storage: deviceStorage() });
	await book.refresh([N]);
});
afterEach(async () => {
	await page.render(null);
	book.close();
	fetcher.mockRestore();
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});

/** The note, open to be written in at one place of the page. */
function Place() {
	const paper = parts.usePocket()?.paper(N);
	if (!paper) return null;
	return (
		<section>
			<parts.Title book={book} id={N} title={paper.title} done={() => {}} />
			<parts.PocketBody
				book={book}
				id={N}
				body={paper.body}
				suggestions={[]}
				knight=""
				handle={{ current: undefined }}
			/>
		</section>
	);
}
const show = (places: string[]) =>
	page.render(
		<parts.PocketContext.Provider value={book}>
			{places.map((place) => (
				<Place key={place} />
			))}
		</parts.PocketContext.Provider>,
	);
const fields = (place: number) => [
	...(page.container
		.querySelectorAll("section")
		[place]?.querySelectorAll("textarea") ?? []),
];
const compose = (node: HTMLTextAreaElement | undefined, value: string) =>
	page.act(() => {
		if (!node) throw new Error("no field");
		node.focus();
		node.dispatchEvent(
			new CompositionEvent("compositionstart", { bubbles: true }),
		);
		node.value = value;
		node.dispatchEvent(
			new InputEvent("input", { bubbles: true, isComposing: true }),
		);
	});

test("a place that closes lets the note go only when the word was composed in it", async () => {
	await show(["here", "there"]);
	await compose(fields(0)[1], "One \u4f60");
	await show(["here"]);
	expect(book.composing(N)).toBe(true);
	expect(book.paper(N)?.body).toBe("One");
	await show([]);
	expect(book.composing(N)).toBe(false);
});

test("a word that is composed when its field leaves the page is kept, in the text and in the title", async () => {
	await show(["here"]);
	await compose(fields(0)[1], "One \u4f60");
	await show([]);
	expect(book.paper(N)?.body).toBe("One \u4f60");
	await show(["here"]);
	await compose(fields(0)[0], "Plan \u4f60");
	await show([]);
	expect(book.paper(N)).toMatchObject({
		title: "Plan \u4f60",
		body: "One \u4f60",
	});
});
