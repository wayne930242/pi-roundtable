// One Space on a page of its own, over the server of `space-fixture.ts`.
import { spyOn } from "bun:test";
import type { ConfigView } from "../../src/api-types.ts";
import { ActionMenuHost } from "../components/action-menu.tsx";
import { Toaster } from "../components/toaster.tsx";
import { openPage, releaseDom } from "../dom.ts";
import { ConfigContext } from "../lib/config.ts";
import { signInForNotes } from "../lib/pocket-device.ts";
import { SpacesContext } from "../lib/space-live.ts";
import { type SpaceServer, uuid } from "./space-fixture.ts";

const config: ConfigView = { title: "App", panes: [], timeZone: "UTC" };

export async function spacePage() {
	const page = await openPage();
	const { SpaceShelf, SpaceView, SpacesBook } = await import(
		"../pages/space.tsx"
	);
	let server: SpaceServer;
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		return (
			(await server.answer(url.pathname.slice(1), url.searchParams, init)) ??
			Response.json({}, { status: 404 })
		);
	}) as typeof fetch);
	let book: InstanceType<typeof SpacesBook> | undefined;
	const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
		page.container.querySelector<T>(selector);
	const settle = (ms = 0) => page.act(() => Bun.sleep(ms));
	async function until(what: () => unknown, told: string) {
		const end = Date.now() + 2000;
		while (!what()) {
			if (Date.now() > end)
				throw new Error(`${told}: ${page.container.textContent.slice(0, 600)}`);
			await settle(5);
		}
	}
	const button = (text: string, scope = "") => {
		const found = [
			...page.container.querySelectorAll<HTMLButtonElement>(
				`${scope} button, ${scope} [role=tab]`,
			),
		].find(
			(one) =>
				one.textContent.includes(text) ||
				one.getAttribute("aria-label")?.includes(text),
		);
		if (!found) throw new Error(`no button "${text}"`);
		return found;
	};
	return {
		page,
		find,
		settle,
		until,
		button,
		text: () => page.container.textContent,
		get book() {
			if (!book) throw new Error("no book");
			return book;
		},
		/** A new login, or the same one after a reload, over this server. */
		async open(over: SpaceServer, owner = "owner") {
			server = over;
			book?.close();
			signInForNotes(owner);
			book = new SpacesBook({ owner });
			await book.load();
			await page.render(null);
		},
		async show(id: string | null = uuid(1)) {
			await page.render(
				<ConfigContext.Provider value={config}>
					<SpacesContext.Provider value={book}>
						{id ? <SpaceView id={id} /> : <SpaceShelf />}
						<Toaster />
						<ActionMenuHost />
					</SpacesContext.Provider>
				</ConfigContext.Provider>,
			);
			await settle(5);
		},
		async type(selector: string, text: string) {
			const field = find<HTMLInputElement>(selector);
			if (!field) throw new Error(`no field ${selector}`);
			await page.act(() => {
				Object.getOwnPropertyDescriptor(
					Object.getPrototypeOf(field),
					"value",
				)?.set?.call(field, text);
				field.dispatchEvent(new Event("input", { bubbles: true }));
			});
		},
		async key(node: Element | null, key: string, more: object = {}) {
			await page.act(() => {
				node?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key,
						bubbles: true,
						cancelable: true,
						...more,
					}),
				);
			});
		},
		async reset() {
			await page.render(null);
			book?.close();
			book = undefined;
			localStorage.clear();
		},
		async close() {
			fetcher.mockRestore();
			await page.unmount();
			await releaseDom();
		},
	};
}
export type SpacePageFixture = Awaited<ReturnType<typeof spacePage>>;
