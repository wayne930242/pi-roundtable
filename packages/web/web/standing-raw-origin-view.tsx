import { expect, spyOn } from "bun:test";
import { partial } from "pi-roundtable/testing";
import { APP_PROTOCOL_VERSION, type ConfigView } from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { loadKit } from "./lib/kit.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { viewport } from "./workspace-fixture.tsx";

interface RequestView {
	config: ConfigView;
	origin: string;
	owner: string;
	socket: string;
	cid: string;
	fromBoard: boolean;
}

// The app sends its own headers and body. Only the mount and transport change:
// proxy relative API calls to the test host's Unix socket, not the network.
export async function requestStanding({
	config,
	origin,
	owner,
	socket,
	cid,
	fromBoard,
}: RequestView) {
	const {
		fetch: send,
		Response: NativeResponse,
		EventSource: events,
	} = globalThis;
	const page = await openPage();
	// The in-process Bun server must still return native responses.
	Reflect.set(globalThis, "Response", NativeResponse);
	Reflect.set(
		globalThis,
		"EventSource",
		class extends EventTarget {
			close() {}
		},
	);
	const pending = new Set<Promise<Response>>();
	const proxy = spyOn(globalThis, "fetch").mockImplementation(((
		input,
		init,
	) => {
		const path = String(input).slice(4);
		if (path === "config")
			return Promise.resolve(Response.json({ ...config, mountPath: "/app" }));
		const response = send(`http://localhost/console/api/${path}`, {
			...init,
			signal: undefined,
			headers: { ...init?.headers, origin, "x-actor": "owner" },
			unix: socket,
		});
		pending.add(response);
		return response;
	}) as typeof fetch);
	async function settle() {
		for (let i = 0; pending.size && i < 20; i++) {
			const batch = [...pending];
			pending.clear();
			await page.act(async () => {
				await Promise.all(batch);
			});
		}
		expect(pending.size).toBe(0);
	}
	try {
		await Promise.all([
			loadKit(),
			import("./steady-shell.tsx"),
			import("./pages/task-board.tsx"),
			import("./components/host-ui.tsx"),
		]);
		viewport(fromBoard ? 1440 : 390);
		window.history.replaceState(
			null,
			"",
			fromBoard ? "/app/tasks" : `/app/tasks/${cid}`,
		);
		setConnection(
			partial<AppConnection>({
				send: () => true,
				focus: (room) => store.dispatch({ type: "focused", room }),
			}),
		);
		store.dispatch({
			type: "ready",
			protocol: APP_PROTOCOL_VERSION,
			principal: owner,
			name: "Owner",
			uploads: { perMessage: 3, maxBytes: 100 },
		});
		await page.render(<App />);
		await settle();
		if (fromBoard) {
			await page.click(page.container.querySelector(".work-index .task-row"));
			await settle();
		}
		expect(window.location.pathname).toBe(`/app/tasks/${cid}`);
		expect(page.container.textContent).toContain("Check this table");
		const press = async (label: string) => {
			const button = [...page.container.querySelectorAll("button")].find(
				(el) =>
					el.getAttribute("aria-label") === label ||
					el.textContent.trim() === label,
			);
			await page.click(button ?? null);
			await settle();
		};
		await press("Task actions");
		await press("Request standing task");
		expect(page.container.textContent).toContain("Cancel request");
	} finally {
		await page.unmount();
		setConnection(undefined);
		proxy.mockRestore();
		await releaseDom();
		Reflect.set(globalThis, "EventSource", events);
	}
}
