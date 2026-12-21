import { useLayoutEffect, useReducer, useState } from "react";
import type { TaskWebhooksView } from "../../src/webhooks/types.ts";
import { ApiFailure, taskRequest } from "../lib/api.ts";
import { store, useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { taskWorkspace } from "../lib/primary-chat.ts";
import { toast } from "../lib/toast.ts";
import { receiveHookFeedback } from "../lib/webhook-feedback.ts";
import {
	type HookScope,
	reloadHooks,
	useHookRead,
	useHookScope,
	useHookWorkspace,
} from "../lib/webhook-owner.ts";
import { WebhookUrlDialog } from "./webhook-parts.tsx";

interface Receipt {
	/** Only the still-open editor on its original connection can show a result directly. */
	direct?: number;
	path: string;
	id: string;
	name: string;
	url: string;
	destination: boolean;
}

export function WebhookReceipts() {
	const config = useConfig();
	const workspace = useHookWorkspace();
	const owner = useSelector((state) =>
		state.forbidden || state.gate?.length || state.connection === "closed"
			? undefined
			: state.principal?.id,
	);
	const [epoch, forget] = useReducer((n: number) => n + 1, 0);
	return owner && taskWorkspace(config) ? (
		<Receipts
			key={JSON.stringify([workspace, owner, epoch])}
			owner={owner}
			workspace={workspace}
			forget={forget}
		/>
	) : null;
}

function Receipts({
	owner,
	workspace,
	forget,
}: {
	owner: string;
	workspace: string;
	forget(): void;
}) {
	const scope = useHookScope();
	const [urls, setUrls] = useState<Receipt[]>([]);
	useLayoutEffect(() => {
		const notices: { text: string; tone: "danger" | "info" }[] = [];
		let visit = new AbortController();
		let dirty = false;
		const end = () => {
			detach();
			stop();
			visit.abort();
			forget();
		};
		// Observe every change, even if React batches A -> B -> A into one render.
		const check = () => {
			const state = store.getState();
			if (
				state.principal?.id !== owner ||
				state.forbidden ||
				state.gate?.length ||
				state.connection === "closed"
			)
				return end();
			if (state.connection !== "open") return visit.abort();
			if (!dirty) return;
			dirty = false;
			reloadHooks();
			if (visit.signal.aborted) visit = new AbortController();
			for (const { text, tone } of notices.splice(0))
				toast(text, tone, undefined, visit.signal);
		};
		const detach = receiveHookFeedback({
			owner,
			workspace,
			forget: end,
			accept(result, direct) {
				if ("made" in result) {
					const { made, path, destination } = result;
					const { id, name } = made.webhook;
					const receipt = {
						direct,
						path,
						id,
						name,
						url: made.url,
						destination,
					};
					setUrls((list) => [...list, receipt]);
				} else notices.push(result);
				dirty = true;
				check();
			},
		});
		const stop = store.subscribe(check);
		window.addEventListener("pagehide", end);
		return () => {
			detach();
			stop();
			window.removeEventListener("pagehide", end);
			visit.abort();
		};
	}, [owner, workspace, forget]);
	const first = urls[0];
	if (!scope || !first) return null;
	const close = () => setUrls((list) => list.filter((item) => item !== first));
	const key = JSON.stringify([first.path, first.id, scope.connects]);
	return first.direct === scope.connects ? (
		<WebhookUrlDialog key={key} shown={first} onClose={close} />
	) : (
		<Recheck key={key} scope={scope} receipt={first} close={close} />
	);
}

// After reconnect or leaving the editor the hook could already be revoked.
// This list has no secrets. A transient read failure waits for the next live refresh.
function Recheck({
	scope,
	receipt,
	close,
}: {
	scope: HookScope;
	receipt: Receipt;
	close(): void;
}) {
	const { data } = useHookRead(scope, receipt.id, async (signal) => {
		try {
			const { webhooks } = await taskRequest<
				Pick<TaskWebhooksView, "webhooks">
			>(scope.owner, receipt.path, { signal });
			return webhooks.some((hook) => hook.id === receipt.id);
		} catch (error) {
			if (
				error instanceof ApiFailure &&
				[401, 403, 404].includes(error.status ?? 0)
			)
				return false;
			throw error;
		}
	});
	useLayoutEffect(() => {
		if (data === false) close();
	}, [data, close]);
	return data ? <WebhookUrlDialog shown={receipt} onClose={close} /> : null;
}
