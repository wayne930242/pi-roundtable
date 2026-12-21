import { useLayoutEffect, useReducer, useRef, useState } from "react";
import type { TaskWebhooksView } from "../../src/webhooks/types.ts";
import { taskRequest } from "../lib/api.ts";
import { store, useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { taskWorkspace } from "../lib/primary-chat.ts";
import { toast } from "../lib/toast.ts";
import {
	type HookReturn,
	receiveHookFeedback,
} from "../lib/webhook-feedback.ts";
import {
	currentScope,
	type HookScope,
	hookAccessDenied,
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
	focus?: HookReturn;
}

interface ReturnFocus extends HookReturn {
	previous?: WeakRef<HTMLElement>;
}

function restoreFocus(focus: ReturnFocus) {
	if (window.location.href !== focus.route) return;
	const { fallback } = focus;
	// Reconnect can replace the page's list or the form inside the same open sheet.
	const current =
		fallback === "page"
			? document.querySelector<HTMLElement>(".hook-list > .card-head > button")
			: "field" in fallback
				? document.getElementById(fallback.field)
				: fallback.create?.deref();
	const trigger =
		fallback !== "page" && "panel" in fallback
			? [...document.querySelectorAll<HTMLElement>("[data-hook-trigger]")].find(
					(button) => button.dataset.hookTrigger === fallback.panel,
				)
			: undefined;
	for (const target of [
		focus.opener?.deref(),
		current,
		focus.previous?.deref(),
		trigger,
	]) {
		if (
			!target?.isConnected ||
			target.matches(":disabled") ||
			target.closest("[hidden], [inert], dialog:not([open])")
		)
			continue;
		if (
			document.activeElement !== document.body &&
			document.activeElement !== target
		)
			return;
		for (const sheet of document.querySelectorAll("dialog[open]")) {
			if (!sheet.contains(target)) return;
		}
		target.focus();
		if (document.activeElement !== target) continue;
		target.dataset.hookReturn = "";
		target.addEventListener(
			"blur",
			() => {
				delete target.dataset.hookReturn;
			},
			{ once: true },
		);
		return;
	}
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
						focus: result.focus,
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
	const returning = useRef<ReturnFocus>(undefined);
	useLayoutEffect(() => {
		const focus = returning.current;
		returning.current = undefined;
		if (focus && !first && scope && currentScope(scope)) restoreFocus(focus);
	}, [first, scope]);
	if (!scope || !first) return null;
	const discard = () =>
		setUrls((list) => list.filter((item) => item !== first));
	const close = (previous?: WeakRef<HTMLElement>) => {
		if (first.focus) returning.current = { ...first.focus, previous };
		discard();
	};
	const key = JSON.stringify([first.path, first.id, scope.connects]);
	return first.direct === scope.connects ? (
		<WebhookUrlDialog key={key} shown={first} onClose={() => close()} />
	) : (
		<Recheck
			key={key}
			scope={scope}
			receipt={first}
			close={close}
			discard={discard}
		/>
	);
}

// After reconnect or leaving the editor the hook could already be revoked.
// This list has no secrets. A transient read failure waits for the next live refresh.
function Recheck({
	scope,
	receipt,
	close,
	discard,
}: {
	scope: HookScope;
	receipt: Receipt;
	close(previous?: WeakRef<HTMLElement>): void;
	discard(): void;
}) {
	const { data } = useHookRead(scope, receipt.id, async (signal) => {
		try {
			const { webhooks } = await taskRequest<
				Pick<TaskWebhooksView, "webhooks">
			>(scope.owner, receipt.path, { signal });
			return webhooks.some((hook) => hook.id === receipt.id);
		} catch (error) {
			if (hookAccessDenied(error)) return false;
			throw error;
		}
	});
	const previous = useRef<WeakRef<HTMLElement>>(undefined);
	useLayoutEffect(() => {
		if (data === false) discard();
	}, [data, discard]);
	// The original sheet may be gone. Remember what this late dialog covers before showModal runs.
	useLayoutEffect(() => {
		const el = document.activeElement;
		if (
			data &&
			el instanceof HTMLElement &&
			el !== document.body &&
			!el.closest("dialog")
		)
			previous.current = new WeakRef(el);
	}, [data]);
	return data ? (
		<WebhookUrlDialog shown={receipt} onClose={() => close(previous.current)} />
	) : null;
}
