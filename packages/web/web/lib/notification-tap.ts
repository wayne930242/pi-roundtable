import { useLayoutEffect, useRef } from "react";
import { store } from "./app-store.ts";
import {
	clearLaunch,
	keepLaunch,
	LAUNCH_LIFETIME,
	locator,
	pendingLaunch,
} from "./approval-launch.ts";
import { openNotification } from "./waiting.ts";
import { followUrl } from "./where.ts";

let cancel: (() => void) | undefined;
let gateReload = false;
let binding: Promise<void> | undefined;
let tapEpoch = 0;

/** The config can already owe steps before the first socket frame. The page
 * finishing them must reload, not open (and lose) the dialog on its way out. */
export function useGateReload(gated: boolean) {
	const wasGated = useRef(gated);
	useLayoutEffect(() => {
		gateReload ||= gated;
		if (wasGated.current && !gated) {
			const reload = () => window.location.reload();
			if (binding) void binding.then(reload);
			else reload();
		}
		wasGated.current = gated;
	}, [gated]);
	useLayoutEffect(
		() => () => {
			gateReload = false;
		},
		[],
	);
}

export function forgetNotification(base = new URL("./", document.baseURI)) {
	tapEpoch++;
	cancel?.();
	clearLaunch(base);
}

/** No card lookup before the socket identifies the viewer. A warm tap can arrive
 * while the app is still loading, before the sheet host or even the login exists. */
function exact(
	base: URL,
	ref: string | null,
	cold?: ReturnType<typeof pendingLaunch>,
) {
	let launch = cold;
	const at = launch?.at ?? Date.now();
	let owner = store.getState().principal?.id;
	let gated = false;
	let checked = false;
	const stop = () => {
		unsubscribe();
		clearTimeout(timer);
		window.removeEventListener("pagehide", stop);
		binding = undefined;
		cancel = undefined;
	};
	const discard = () => {
		stop();
		launch?.consume();
	};
	function show() {
		if (cancel !== discard) return;
		const state = store.getState();
		const viewer = state.principal?.id;
		const age = Date.now() - at;
		if (
			age < 0 ||
			age >= LAUNCH_LIFETIME ||
			state.forbidden ||
			(owner !== undefined && owner !== viewer)
		)
			return discard();
		if (!viewer || state.connection !== "open") return;
		owner = viewer;
		gated ||= gateReload || !!state.gate?.length;
		if (gated && !launch && ref) launch = keepLaunch(base, ref, at);
		if (launch && !checked && (gated || launch.bound)) {
			binding ??= launch
				.bind(viewer)
				.catch(() => false)
				.then((matches) => {
					if (cancel !== discard) return;
					binding = undefined;
					if (!matches) return discard();
					checked = true;
					show();
				});
			return;
		}
		if (gated) return;
		stop();
		if (launch && !launch.consume()) return;
		if (ref) store.approvals.refresh();
		openNotification(ref ?? undefined);
	}
	const unsubscribe = store.subscribe(show);
	const timer = setTimeout(discard, at + LAUNCH_LIFETIME - Date.now());
	window.addEventListener("pagehide", stop, { once: true });
	cancel = discard;
	show();
}

export function resumeNotification(base: URL) {
	const launch = pendingLaunch(base);
	if (launch && !cancel) exact(base, launch.ref, launch);
}

/** Only the active worker for this app may ask an uncontrolled document to
 * receive an exact tap. Never advertise a viewer or any card in the reply. */
export async function answerApprovalProbe(base: URL, event: MessageEvent) {
	const [port] = event.ports;
	if (!port) return;
	const source = event.source;
	const workers = navigator.serviceWorker;
	const epoch = tapEpoch;
	const { connects } = store.getState();
	const current = () =>
		epoch === tapEpoch && store.getState().connects === connects;
	if (
		!source ||
		!("scriptURL" in source) ||
		source.scriptURL !== new URL("sw.js", base).href ||
		workers.controller
	)
		return port.close();
	const registration = await workers
		.getRegistration(base.href)
		.catch(() => undefined);
	const state = store.getState();
	if (
		!current() ||
		registration?.scope !== base.href ||
		registration.active !== source ||
		!state.principal ||
		state.forbidden ||
		state.gate?.length ||
		state.connection !== "open" ||
		!state.approvals
	)
		return port.close();
	const close = () => {
		// Some runtimes drain queued messages synchronously during close().
		port.onmessage = null;
		port.close();
	};
	const timer = setTimeout(close, 2000);
	port.onmessage = ({ data }) => {
		clearTimeout(timer);
		close();
		if (data?.type === "roundtable:approval" && current())
			notificationTap(base, data);
	};
	port.postMessage({ type: "roundtable:ready" });
}

export function notificationTap(base: URL, data: unknown) {
	if (!data || typeof data !== "object" || !("type" in data)) return;
	if (data.type === "roundtable:approval") {
		forgetNotification(base);
		exact(base, "approval" in data ? locator(data.approval) : null);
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
