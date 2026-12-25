// The pages of the Spaces with the Helper, over the server of `builder-fixture.ts`.
import { ActionMenuHost } from "../../components/action-menu.tsx";
import { uuid } from "../space-fixture.ts";
import { spacePage } from "../space-page-fixture.tsx";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";

export async function helperPage() {
	const f = await spacePage();
	let server: BuilderServer;
	const device = (
		window as unknown as {
			happyDOM: { setViewport(size: { width: number; height: number }): void };
		}
	).happyDOM;
	const box = () => f.find<HTMLTextAreaElement>(".space-helper textarea");
	const text = () => f.find(".space-helper")?.textContent ?? "";
	const press = (name: string, scope = ".space-helper") =>
		f.page.click(f.button(name, scope));
	const read = (space: string | null) =>
		f.page.act(() => f.book.talks.of(space).load());
	const { page, find, settle, until, button, type, key, reset, close } = f;
	const show = (at: string | null) => f.show(at, <ActionMenuHost />);
	return {
		...{ page, find, settle, until, button, type, key, reset, close, show },
		text: f.text,
		box,
		said: text,
		press,
		get server() {
			return server;
		},
		get book() {
			return f.book;
		},
		/** Signs in at this width, at a Space or at the shelf (null). */
		async start({
			over = builderServer(),
			at = uuid(1) as string | null,
			width = 1280,
			owner = "owner",
		} = {}) {
			server = over;
			window.location.hash = at ? `#/space/${at}` : "#/space";
			await f.page.act(() => {
				window.dispatchEvent(new Event("resize"));
				device.setViewport({ width, height: 844 });
			});
			await f.open(over.server, owner);
			f.book.talks.of(null);
			await show(at);
			await f.settle(20);
		},
		/** Opens the talk about the Space shown. */
		async enter(door = "[data-helper-door]") {
			await f.page.click(f.find(door));
			await f.until(() => f.find(".space-turns:not([aria-busy])"), "the talk");
		},
		async tell(words: string) {
			await f.type(".space-helper textarea", words);
			await press("Send");
			await f.settle(5);
		},
		/** The server tells that a talk changed, and the page has read it. */
		async told(space: string | null = uuid(1)) {
			await read(space);
			await f.settle(5);
		},
		toast: () => f.find(".toaster")?.textContent ?? "",
		wait: (what: string, where = text) =>
			f.until(() => where().includes(what), what),
	};
}
export type HelperPage = Awaited<ReturnType<typeof helperPage>>;
