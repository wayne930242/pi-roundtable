import { store } from "./app-store.ts";
import { locator, takeLaunch } from "./approval-launch.ts";
import { openNotification } from "./waiting.ts";
import { followUrl } from "./where.ts";

/** No card lookup before the socket identifies the viewer. A warm tap can arrive
 * while the app is still loading, before the sheet host or even the login exists. */
let cancel: (() => void) | undefined;
function exact(ref: string | null) {
	cancel?.();
	const owner = store.getState().principal?.id;
	function show() {
		const state = store.getState();
		if (state.forbidden || (owner && owner !== state.principal?.id)) {
			cancel?.();
			return;
		}
		if (!state.principal || state.gate?.length || state.connection !== "open")
			return;
		cancel?.();
		cancel = undefined;
		if (ref) store.approvals.refresh();
		openNotification(ref ?? undefined);
	}
	cancel = store.subscribe(show);
	show();
}

export function resumeNotification(base: URL) {
	const ref = takeLaunch(base);
	if (ref !== undefined) exact(ref);
}

export function notificationTap(base: URL, data: unknown) {
	if (!data || typeof data !== "object" || !("type" in data)) return;
	if (data.type === "roundtable:approval") {
		exact("approval" in data ? locator(data.approval) : null);
		return;
	}
	if (
		data.type !== "roundtable:open" ||
		!("url" in data) ||
		typeof data.url !== "string"
	)
		return;
	const url = URL.parse(data.url, base);
	if (
		!url ||
		url.origin !== base.origin ||
		!url.pathname.startsWith(base.pathname)
	)
		return;
	if (!followUrl(url)) window.location.assign(url);
}
