import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { Sheet } from "./sheet.tsx";
import { installDestinationStyle } from "./webhook-recipient.tsx";

interface Step {
	url: string;
	token: string;
	live: boolean;
	busy(): boolean;
	close(): void;
	after?: () => void;
}

// A panel and its editor are siblings. Their cleanups can run in either order,
// but history traversal is asynchronous: consume the whole closed suffix at once.
const steps: Step[] = [];
const opening: Step[] = [];
let traversing = false;

function push(step: Step) {
	const { history } = window;
	history.pushState({ ...history.state, rtHook: step.token }, "", step.url);
	steps.push(step);
	window.addEventListener("popstate", onPop, true);
}

function reconcile() {
	if (traversing) return;
	const top = steps.at(-1);
	const { history, location } = window;
	if (
		top &&
		(!top.live || top.after) &&
		top.url === location.href &&
		history.state?.rtHook === top.token
	) {
		const keep = steps.findLastIndex((step) => step.live && !step.after) + 1;
		traversing = true;
		history.go(keep - steps.length);
		return;
	}
	for (const step of opening.splice(0)) {
		if (step.live && step.url === location.href) push(step);
	}
}

function onPop(event: PopStateEvent) {
	const top = steps.at(-1);
	if (!top) return;
	const sameRoute = window.location.href === top.url;
	const token = window.history.state?.rtHook;
	if (sameRoute && top.token === token) return;
	traversing = false;
	if (sameRoute) event.stopImmediatePropagation();
	const last = sameRoute ? steps.findLastIndex((s) => s.token === token) : -1;
	const popped = steps.splice(last + 1);
	if (sameRoute && top.live && top.busy()) {
		// Back isn't cancellation. Restore exactly the steps the browser consumed.
		for (const step of popped) push(step);
		return;
	}
	if (!steps.length) window.removeEventListener("popstate", onPop, true);
	for (const step of popped.reverse()) {
		if (!step.live) continue;
		if (sameRoute && step.after) {
			// Unmount first so cleanup can focus the opener before navigation.
			flushSync(step.close);
			queueMicrotask(step.after);
		} else step.close();
	}
	reconcile();
}

/** As with the phone menu, navigate only once Back has restored the real route. */
export function leaveWebhookPanel(after: () => void) {
	const panel = steps.findLast((step) => step.live);
	if (!panel || panel.after || panel.busy()) return;
	panel.after = after;
	reconcile();
}

export function WebhookSheet(props: {
	title: string;
	children: ReactNode;
	busy?: RefObject<boolean>;
	onClose(): void;
}) {
	installDestinationStyle();
	const latest = useRef({ busy: props.busy, close: props.onClose });
	latest.current = { busy: props.busy, close: props.onClose };
	const opener = useRef<Element | null>(null);
	useLayoutEffect(() => {
		// Strict Mode can run the second setup after showModal has moved focus.
		opener.current ??= document.activeElement;
		const focus = opener.current;
		const step: Step = {
			url: window.location.href,
			token: crypto.randomUUID(),
			live: true,
			busy: () => latest.current.busy?.current ?? false,
			close: () => latest.current.close(),
		};
		opening.push(step);
		queueMicrotask(reconcile);
		return () => {
			step.live = false;
			queueMicrotask(() => {
				reconcile();
				if (
					window.location.href === step.url &&
					focus instanceof HTMLElement &&
					focus.isConnected
				)
					focus.focus({ preventScroll: true });
			});
		};
	}, []);
	return (
		<Sheet open immediate title={props.title} onClose={props.onClose}>
			{props.children}
		</Sheet>
	);
}
