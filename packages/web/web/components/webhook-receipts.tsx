import { useLayoutEffect, useState } from "react";
import type { CreatedWebhookView } from "../../src/webhooks/types.ts";
import {
	currentScope,
	type HookScope,
	useHookScope,
} from "../lib/webhook-owner.ts";
import { WebhookUrlDialog } from "./webhook-parts.tsx";

// A pending creation can outlive its sheet or route. Only the live owner shell
// receives the single-use response; never put it in the router or a query cache.
let receive: ((scope: HookScope, made: CreatedWebhookView) => void) | undefined;
export function showWebhookUrl(scope: HookScope, made: CreatedWebhookView) {
	receive?.(scope, made);
}
export function WebhookReceipts() {
	const scope = useHookScope();
	return scope ? <Receipts key={JSON.stringify(scope)} /> : null;
}
function Receipts() {
	const [urls, setUrls] = useState<
		{ name: string; url: string; destination: true }[]
	>([]);
	useLayoutEffect(() => {
		receive = (scope, made) => {
			if (currentScope(scope))
				setUrls((list) => [
					...list,
					{ name: made.webhook.name, url: made.url, destination: true },
				]);
		};
		return () => {
			receive = undefined;
		};
	}, []);
	return urls.length ? (
		<WebhookUrlDialog
			shown={urls[0]}
			onClose={() => setUrls((list) => list.slice(1))}
		/>
	) : null;
}
