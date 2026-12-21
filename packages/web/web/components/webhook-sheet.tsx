import {
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useLayoutEffect,
	useRef,
} from "react";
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
const Forward = createContext<((token: string) => void) | undefined>(undefined);

/** Remember just the last action's identifiers for this mounted owner and layer.
 * Forward rebuilds from the current listing, never from a saved draft or URL. */
export function useWebhookForward<T>(
	action: T | undefined,
	restore: (action: T) => void,
) {
	const saved = useRef<{ action: T; token: string; url: string } | undefined>(
		undefined,
	);
	const show = useRef(restore);
	show.current = restore;
	useLayoutEffect(() => {
		const visit = (event: PopStateEvent) => {
			const step = saved.current;
			if (
				!step ||
				window.history.state?.rtHook !== step.token ||
				location.href !== step.url ||
				steps.some((s) => s.token === step.token)
			)
				return;
			event.stopImmediatePropagation();
			show.current(step.action);
		};
		window.addEventListener("popstate", visit, true);
		return () => window.removeEventListener("popstate", visit, true);
	}, []);
	return {
		Provider: Forward.Provider,
		value: (token: string) => {
			if (action !== undefined)
				saved.current = { action, token, url: location.href };
		},
	};
}
const opening: Step[] = [];
let traversing = false;

function push(step: Step) {
	const { history } = window;
	if (history.state?.rtHook !== step.token)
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
	ariaLabel?: string;
	children: ReactNode;
	busy?: RefObject<boolean>;
	onClose(): void;
}) {
	installDestinationStyle();
	const latest = useRef({ busy: props.busy, close: props.onClose });
	latest.current = { busy: props.busy, close: props.onClose };
	const opener = useRef<Element | null>(null);
	const remember = useRef(useContext(Forward));
	useLayoutEffect(() => {
		// Strict Mode can run the second setup after showModal has moved focus.
		opener.current ??= document.activeElement;
		const focus = opener.current;
		const current = window.history.state?.rtHook;
		const token =
			remember.current && current && !steps.some((s) => s.token === current)
				? current
				: crypto.randomUUID();
		remember.current?.(token);
		const step: Step = {
			url: window.location.href,
			token,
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
		<Sheet
			open
			immediate
			title={props.title}
			ariaLabel={props.ariaLabel}
			onClose={props.onClose}
		>
			{props.children}
		</Sheet>
	);
}
