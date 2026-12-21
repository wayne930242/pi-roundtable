import type { RefObject } from "react";
import type { CreatedWebhookView } from "../../src/webhooks/types.ts";
import { translate as t } from "./messages.ts";
import { currentScope, type HookScope } from "./webhook-owner.ts";

type Feedback =
	| { made: CreatedWebhookView; path: string; destination: boolean }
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
export function receiveHookFeedback(next: Receiver) {
	receiver = next;
	return () => {
		if (receiver === next) receiver = undefined;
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
