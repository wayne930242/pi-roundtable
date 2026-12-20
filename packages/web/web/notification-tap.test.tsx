import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL_VERSION,
	type ManagedApprovalView,
} from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { SwitcherDrawer, useSwitcher } from "./components/switcher.tsx";
import { WaitingSheetHost } from "./components/waiting-sheet.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { notificationTap, resumeNotification } from "./lib/notification-tap.ts";
import { setRouting } from "./lib/router.ts";
import { closeWaitingList } from "./lib/waiting.ts";

let page: TestPage;
let restore: () => void;
const base = new URL("http://localhost/console/");
const ready = (approvals = true, principal: string = crypto.randomUUID()) =>
	store.dispatch({
		type: "ready",
		principal,
		protocol: APP_PROTOCOL_VERSION,
		name: "Reader",
		uploads: { perMessage: 1, maxBytes: 100 },
		...(approvals && { approvals: true }),
	});
const make = (message: string): ManagedApprovalView => ({
	kind: "managed",
	origin: { kind: "web", room: "app:agent.one", seat: "one", turnId: "turn" },
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	phase: "open",
	at: new Date().toISOString(),
	expiresAt: new Date(Date.now() + 60000).toISOString(),
	message,
	presenter: "Knight",
	requester: "Reader",
});
const one = make("First"),
	two = make("Second");
let cards: ManagedApprovalView[];
const reads: string[] = [];
let hold: Promise<Response> | undefined;
const writes: string[] = [];
const find = (selector: string) => page.container.querySelector(selector);
const selected = () =>
	find("dialog[open] [data-approval]")?.getAttribute("data-approval");
const tap = (approval: unknown) =>
	page.act(() =>
		notificationTap(base, { type: "roundtable:approval", approval }),
	);
const back = () =>
	page.act(async () => {
		history.back();
		await Bun.sleep(40);
	});
function Page() {
	const switcher = useSwitcher(true);
	return (
		<ConfigContext.Provider
			value={{ panes: ["rooms"], title: "Console", timeZone: "UTC" }}
		>
			<button type="button" onClick={switcher.show}>
				Switch
			</button>
			<SwitcherDrawer {...switcher.drawer} label="Switcher">
				<input defaultValue="search" />
			</SwitcherDrawer>
			<WaitingSheetHost />
		</ConfigContext.Provider>
	);
}
beforeAll(async () => {
	page = await openPage();
	setRouting("/console");
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});
beforeEach(async () => {
	history.replaceState({ rtWork: "marker" }, "", "/console/tasks/work");
	reads.length = writes.length = 0;
	cards = [one, two];
	hold = undefined;
	const fetch = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init: RequestInit = {},
	) => {
		const path = String(url);
		if (init.method === "POST") writes.push(path);
		else reads.push(path);
		if (path === "api/approvals")
			return hold ?? Response.json({ cards, native: [] });
		return new Response(null, { status: 404 });
	}) as typeof globalThis.fetch);
	restore = () => fetch.mockRestore();
	await page.render(<Page />);
});
afterEach(async () => {
	await page.act(async () => {
		closeWaitingList();
		await Bun.sleep(50);
	});
	await page.render(null);
	ready(false);
	store.dispatch({ type: "connection", status: "closed" });
	restore();
	await loadBuiltInMessages(undefined);
	expect(writes).toEqual([]);
});

test("a cold tap waits for fresh login, consumes its tab locator once and opens only the second card", async () => {
	sessionStorage.setItem(
		"rt-open:/console/",
		JSON.stringify({ ref: two.ref, at: Date.now() }),
	);
	await page.act(() => resumeNotification(base));
	expect(reads).toEqual([]);
	expect(find("dialog[open]")).toBeNull();
	await page.act(() => ready());
	expect(selected()).toBe(two.ref);
	expect(history.state.rtWork).toBe("marker");
	await back();
	await page.act(() => resumeNotification(base));
	expect(find("dialog[open]")).toBeNull();
	expect(sessionStorage.getItem("rt-open:/console/")).toBeNull();
});

test("warm tap above the phone switcher consumes one Back, preserving its input and original work step", async () => {
	await page.act(() => ready());
	await page.click(find("button"));
	const input = find("input");
	expect(input).not.toBeNull();
	const url = location.href;
	await tap(two.ref);
	expect(selected()).toBe(two.ref);
	expect(find("dialog[open]")?.textContent).not.toContain("First");
	await tap(one.ref);
	expect(selected()).toBe(one.ref);
	await back();
	expect(find("dialog[open]")).toBeNull();
	expect(find("input")).toBe(input);
	expect(history.state.rtSwitcher).toBe(true);
	await back();
	expect(find("input")).toBeNull();
	expect(history.state).toEqual({ rtWork: "marker" });
	expect(location.href).toBe(url);
});

test("no stale decision while a warm tap rechecks a login, or after it loses admission", async () => {
	await page.act(() => ready());
	const checking = Promise.withResolvers<Response>();
	hold = checking.promise;
	await tap(one.ref);
	expect(find("dialog[open]")?.textContent).not.toContain("First");
	expect(selected()).toBeUndefined();
	await page.act(() => {
		checking.resolve(Response.json({ cards: [two], native: [] }));
	});
	expect(find("dialog[open]")?.textContent).toContain("No longer available");
	expect(selected()).toBeUndefined();
	await back();
	await page.act(async () => {
		history.forward();
		await Bun.sleep(40);
	});
	expect(history.state?.rtWaiting).toBeUndefined();
	expect(find("dialog[open]")).toBeNull();
});

for (const locale of ["en", "zh-TW"])
	test(`a reconnect hides the operation, checks it again and distinguishes loss from absence (${locale})`, async () => {
		await loadBuiltInMessages(locale);
		const label = (text: string) => (locale === "en" ? text : ZH_TW[text]);
		const heading = () => find("dialog[open] .waiting-heading")?.textContent;
		const viewer = crypto.randomUUID();
		await page.act(() => ready(true, viewer));
		await tap(one.ref);
		expect(selected()).toBe(one.ref);
		await page.act(() =>
			store.dispatch({ type: "connection", status: "reconnecting" }),
		);
		expect(selected()).toBeUndefined();
		expect(heading()).toBe(label("Reconnecting…"));
		expect(find("dialog[open] .actions")).toBeNull();
		const checking = Promise.withResolvers<Response>();
		hold = checking.promise;
		await page.act(() => ready(true, viewer));
		expect(heading()).toBe(label("Loading…"));
		expect(selected()).toBeUndefined();
		await page.act(() => {
			checking.resolve(Response.json({ cards, native: [] }));
		});
		expect(selected()).toBe(one.ref);
		expect(heading()).toBe(label("Awaiting approval"));
		hold = Promise.resolve(new Response(null, { status: 503 }));
		await tap(one.ref);
		expect(selected()).toBeUndefined();
		expect(heading()).toBe(label("Reconnecting…"));
		hold = undefined;
		cards = [two];
		await page.act(() => store.dispatch({ type: "approvals_changed" }));
		expect(selected()).toBeUndefined();
		expect(heading()).toBe(label("No longer available"));
	});

test("only the active worker of this same mount can reach a hard-reloaded app, on one port for this login", async () => {
	const { answerApprovalProbe, forgetNotification } = await import(
		"./lib/notification-tap.ts"
	);
	await page.act(() => ready());
	const url = location.href;
	const source = partial<ServiceWorker>({ scriptURL: `${base.href}sw.js` });
	const previous = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
	const workers = {
		controller: null,
		getRegistration: async () => ({ active: source, scope: base.href }),
	};
	Object.defineProperty(navigator, "serviceWorker", {
		configurable: true,
		value: workers,
	});
	const replies: unknown[] = [];
	const ports: MessagePort[] = [];
	const probe = async (sender = source) => {
		const { port1, port2 } = new MessageChannel();
		ports.push(port1, port2);
		port1.onmessage = (event) => replies.push(event.data);
		await answerApprovalProbe(
			base,
			partial<MessageEvent>({
				source: sender,
				ports: [port2],
				data: { type: "roundtable:probe" },
			}),
		);
		await page.act(() => Bun.sleep(15));
		return port1;
	};
	const deliver = (port: MessagePort) =>
		page.act(async () => {
			port.postMessage({ type: "roundtable:approval", approval: two.ref });
			port.postMessage({ type: "roundtable:approval", approval: one.ref });
			await Bun.sleep(20);
		});
	try {
		await probe(partial<ServiceWorker>({ scriptURL: source.scriptURL }));
		workers.getRegistration = async () => ({
			active: source,
			scope: `${base.href}other/`,
		});
		await probe();
		workers.getRegistration = async () => ({
			active: source,
			scope: base.href,
		});
		await page.act(() =>
			store.dispatch({ type: "connection", status: "reconnecting" }),
		);
		await probe();
		expect(replies).toEqual([]);
		await page.act(() => ready());
		const old = await probe();
		expect(replies).toEqual([{ type: "roundtable:ready" }]);
		await page.act(() => ready());
		await deliver(old);
		expect(selected()).toBeUndefined();
		const revoked = await probe();
		forgetNotification(base);
		await deliver(revoked);
		expect(selected()).toBeUndefined();
		await deliver(await probe());
		expect(selected()).toBe(two.ref);
		expect(location.href).toBe(url);
		expect(history.state.rtWork).toBe("marker");
	} finally {
		for (const port of ports) port.close();
		if (previous) Object.defineProperty(navigator, "serviceWorker", previous);
		else Reflect.deleteProperty(navigator, "serviceWorker");
	}
});

test("a second warm tap during a dismiss animation cannot be closed by the first timer", async () => {
	await page.act(() => ready());
	await tap(one.ref);
	await page.click(find(".sheet-head button"));
	await tap(two.ref);
	await page.act(() => Bun.sleep(300));
	expect(selected()).toBe(two.ref);
	await back();
	expect(find("dialog[open]")).toBeNull();
	expect(history.state).toEqual({ rtWork: "marker" });
});

test("an absent, stale, expired or malformed target never opens the only available replacement", async () => {
	const expired = {
		...two,
		expiresAt: new Date(Date.now() - 10).toISOString(),
	};
	cards = [one, expired];
	await page.act(() => ready());
	const url = location.href;
	for (const ref of [
		undefined,
		null,
		[],
		[one.ref],
		"",
		"bogus",
		two.ref,
		crypto.randomUUID(),
	]) {
		await tap(ref);
		expect(find("dialog[open]")?.textContent).toContain("No longer available");
		expect(selected()).toBeUndefined();
		expect(find(".approval-next")).toBeNull();
		expect(location.href).toBe(url);
	}
	await back();
	expect(find("dialog[open]")).toBeNull();
	for (const path of ["https://other.example/console/", "/console-else/"])
		notificationTap(base, { type: "roundtable:open", url: path });
	expect(location.href).toBe(url);
	notificationTap(base, {
		type: "roundtable:open",
		url: "/console/room/x?message=3",
	});
	expect(location.href).toBe(`${base.href}room/x?message=3`);
});
