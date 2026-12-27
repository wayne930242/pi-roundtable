// The guest fixture server builds this owner-only entry for the screenshot states, never the installed page.
import { createRoot } from "react-dom/client";
import { content, rooms, vaultSample } from "../scripts/fixture-vault.ts";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	type ConfigView,
} from "../src/api-types.ts";
import { VAULT_SAMPLE as words } from "../src/i18n/zh-tw-vault.ts";
import { App } from "./app.tsx";
import { store } from "./lib/app-store.ts";
import { frameListeners } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { AppConnection, setConnection } from "./lib/socket.ts";
import { initTheme } from "./lib/theme.ts";
import { NEW_VAULT } from "./lib/vault-note.ts";
import { uuid } from "./pocket-fixture.ts";

const state = Number(new URL(location.href).searchParams.get("state"));
const sample = vaultSample(state);
const config: ConfigView = {
	title: "Notebook",
	look: "vellum",
	locale: "zh-TW",
	timeZone: "Asia/Taipei",
	panes: ["rooms", "schedules", "workspace"],
	tier: "owner",
	app: {
		surface: "app",
		protocol: APP_PROTOCOL,
		openCoordinator: true,
		taskWorkspace: true,
		pocket: true,
		vault:
			state === 110 ? { ready: false, reason: "not-set-up" } : { ready: true },
	},
};
function page() {
	if ([101, 106, 110].includes(state)) return "pocket";
	if ([102, 103].includes(state)) return `pocket/${NEW_VAULT}`;
	if ([104, 105, 117].includes(state)) return `pocket/${uuid(10)}`;
	if ([107, 108, 109].includes(state)) return `pocket/${uuid(state - 94)}`;
	if (state === 120) return "tasks/task%3Aprint";
	if (state === 121) return innerWidth >= 1024 ? "tasks/task%3Adeck" : "tasks";
	return "";
}
initTheme();
await loadKit();
window.history.replaceState(
	null,
	"",
	`${location.pathname}${location.search}#/${page()}`,
);
setConnection(new AppConnection(APP_PROTOCOL));
store.dispatch({
	type: "ready",
	protocol: APP_PROTOCOL_VERSION,
	principal: "owner",
	name: "Owner",
	uploads: { perMessage: 3, maxBytes: 1000 },
});
store.dispatch({ type: "rooms_loaded", rooms });
store.dispatch({ type: "connection", status: "open" });
window.fetch = (async (input, init) => {
	const url = new URL(
		input instanceof Request ? input.url : String(input),
		document.baseURI,
	);
	const path = url.pathname.slice(1);
	const result =
		path === "api/config"
			? config
			: await sample.answer(path, url.searchParams, init);
	return result instanceof Response ? result : Response.json(result);
}) as typeof window.fetch;
const root = document.getElementById("root");
if (!root) throw new Error("No fixture root");
createRoot(root).render(<App />);
function fill(selector: string, value: string) {
	const field = document.querySelector(selector);
	if (!field) return;
	Object.getOwnPropertyDescriptor(
		Object.getPrototypeOf(field),
		"value",
	)?.set?.call(field, value);
	field.dispatchEvent(new Event("input", { bubbles: true }));
}
const target = new Map([
	[102, ".vault-content"],
	[103, ".vault-content"],
	[105, ".vault-actions button"],
	[110, ".pocket-head button[aria-haspopup]"],
	[114, ".vault-body"],
	[122, ".vault-body"],
	[117, ".vault-editor .danger"],
	[119, ".vault-stop"],
]).get(state);
if (target) {
	const observer = new MutationObserver(() => {
		const node = document.querySelector<HTMLElement>(target);
		if (!node) return;
		observer.disconnect();
		if (state === 102 || state === 103) {
			fill(".vault-title input", words.title);
			fill(".vault-host", "api.print.example");
			fill(".vault-content", content + (state === 103 ? " \n" : ""));
		} else if (state === 119) {
			sample.finish();
			const frame = { type: "pocket" as const, uses: true as const, ids: [] };
			for (const listener of frameListeners) listener(frame);
		} else node.click();
	});
	observer.observe(root, { subtree: true, childList: true });
}
