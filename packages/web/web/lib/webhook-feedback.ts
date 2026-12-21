import type { RefObject } from "react";
import type { CreatedWebhookView } from "../../src/webhooks/types.ts";
import { translate as t } from "./messages.ts";
import { signal } from "./signal.ts";
import { currentScope, type HookScope } from "./webhook-owner.ts";

export interface HookReturn {
	route: string;
	opener?: WeakRef<HTMLElement>;
	fallback:
		| "page"
		| { field: string }
		| { panel: string; create?: WeakRef<HTMLElement> };
}

/** A late reply must not keep an old editor or its detached view alive. */
export function hookReturn(
	opener: Element | null,
	fallback: HookReturn["fallback"],
): HookReturn {
	return {
		route: window.location.href,
		opener: opener instanceof HTMLElement ? new WeakRef(opener) : undefined,
		fallback,
	};
}

type Feedback =
	| {
			made: CreatedWebhookView;
			path: string;
			destination: boolean;
			focus?: HookReturn;
	  }
	| { text: string; tone: "danger" | "info" };
interface Receiver {
	owner: string;
	workspace: string;
	accept(result: Feedback, direct?: number): void;
	forget(): void;
}

// The mounted shell holds the URLs. Bind its receiver before sending the request:
// a later login by the same person must not inherit the response.
let receiver: Receiver | undefined;
const visits = signal();
let visit = 0;

/** The shell detaches even on a batched owner switch, but not on a transient disconnect. */
export function useHookVisit(scope?: HookScope) {
	return visits.use(() => {
		if (!receiver) return;
		if (
			scope &&
			(receiver.owner !== scope.owner || receiver.workspace !== scope.workspace)
		)
			return;
		return visit;
	});
}
export function receiveHookFeedback(next: Receiver) {
	receiver = next;
	visit++;
	visits.emit();
	return () => {
		if (receiver !== next) return;
		receiver = undefined;
		visits.emit();
	};
}
export function forgetHookFeedback() {
	receiver?.forget();
}
export function beginHookSave(scope: HookScope, editor: RefObject<boolean>) {
	const target = receiver;
	if (
		!target ||
		target.owner !== scope.owner ||
		target.workspace !== scope.workspace ||
		!currentScope(scope)
	)
		throw new Error(t("Task unavailable."));
	return (result: Feedback) => {
		if (receiver === target)
			target.accept(result, editor.current ? scope.connects : undefined);
	};
}
