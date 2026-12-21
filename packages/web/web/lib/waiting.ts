import { useLayoutEffect } from "react";
import type {
	ApprovalDetail,
	TaskStatusCardView,
} from "../../src/api-types.ts";
import { store } from "./app-store.ts";
import {
	type TaskScope,
	type WaitingEntry,
	type WaitingScope,
	waitingIndex,
} from "./approval-index.ts";
import { reducedMotion } from "./motion.ts";
import { navigate } from "./router.ts";
import { signal } from "./signal.ts";
import { matchesTarget } from "./task-view.ts";

const { emit, use } = signal();
let target: string | undefined;

// The sheet lives outside the board. Bind only the opening button's exact row
// to its scope object, never to a reusable task id or a history entry.
const sources = new WeakMap<TaskScope, readonly TaskStatusCardView[]>();
const changed = signal();
export function useTaskSource(
	scope: TaskScope,
	cards?: readonly TaskStatusCardView[],
) {
	const card = cards?.find((row) => matchesTarget(row, scope));
	useLayoutEffect(() => {
		if (!card) return;
		sources.set(scope, [card]);
		changed.emit();
		return () => {
			sources.delete(scope);
			changed.emit();
		};
	}, [scope, card]);
}
export function useWaitingSource(scope?: WaitingScope) {
	return changed.use(() =>
		scope && "taskId" in scope ? sources.get(scope) : undefined,
	);
}

/** Keep only a locator, never a copy of a card or a grant. A notification has no picker scope. */
export interface WaitingView {
	owner: string | undefined;
	scope?: WaitingScope | undefined;
	/** Only a room chip can bring a native question back in this surface. */
	scroller?: WeakRef<HTMLElement>;
	selection?: {
		ref: string | undefined;
		generation?: string;
		prompt?: string;
		beforeRefresh?: WeakRef<ApprovalDetail>;
	};
	/** Only the original picker's choices may be offered as alternatives. */
	choices?: ReadonlyMap<string, string> | undefined;
}
let view: WaitingView | undefined;
export function useWaitingView() {
	useLayoutEffect(() => {
		// Forward or reload can land on a closed dialog step. Never resurrect it or
		// mistake the copied marker for a second still-active dialog.
		const clear = () => {
			if (layer || !history.state?.rtWaiting) return;
			const { rtWaiting: _closed, ...prior } = history.state;
			history.replaceState(prior, "", location.href);
		};
		clear();
		window.addEventListener("popstate", clear);
		return () => window.removeEventListener("popstate", clear);
	}, []);
	return use(() => view);
}

// One Back step for the whole interaction, including picker and deliberate switches.
// Don't replay a route, close the underlying switcher or ask an editor to discard work.
let layer:
	| { token: string; url: string; focus: Element | null; after?: () => void }
	| undefined;
function leave() {
	const last = layer;
	window.removeEventListener("popstate", onPop, true);
	layer = undefined;
	view = undefined;
	emit();
	queueMicrotask(() => {
		if (!layer && last?.focus instanceof HTMLElement && last.focus.isConnected)
			last.focus.focus({ preventScroll: true });
		last?.after?.();
	});
}
function onPop(event: PopStateEvent) {
	if (!layer || history.state?.rtWaiting === layer.token) return;
	if (location.href === layer.url) event.stopImmediatePropagation();
	leave();
}
function present(next: WaitingView) {
	if (layer?.after) {
		layer.after = () => present(next);
		return;
	}
	if (!layer) {
		const token = crypto.randomUUID();
		layer = { token, url: location.href, focus: document.activeElement };
		history.pushState({ ...history.state, rtWaiting: token }, "", layer.url);
		window.addEventListener("popstate", onPop, true);
	}
	view = next;
	emit();
}
function dismiss(then: () => void) {
	if (!layer) return then();
	if (layer.after) return;
	layer.after = then;
	if (history.state?.rtWaiting === layer.token) history.back();
	else leave();
}
export const closeWaitingList = () => dismiss(() => {});

export function openNotification(ref: string | undefined) {
	const state = store.getState();
	const card = ref ? state.approvals?.byRef.get(ref) : undefined;
	present({
		owner: state.principal?.id,
		// The last authorized object is not a fresh admission after the app was in
		// the background. Don't retain it or reveal it on a new notification.
		selection: {
			ref,
			...(card && {
				generation: card.generation,
				beforeRefresh: new WeakRef(card),
			}),
		},
	});
}

/** The caller passes the rows actually drawn. Never look up a new sole card on a delayed tap. */
export function openWaiting(
	rows: readonly WaitingEntry[],
	scope?: WaitingScope,
	root?: HTMLElement | null,
) {
	const owner = store.getState().principal?.id;
	const [only] = rows;
	if (!only) return;
	if (rows.length > 1) {
		const choices = new Map(
			rows.flatMap((row) =>
				row.kind === "approval"
					? [[row.id, row.approval.generation] as const]
					: [],
			),
		);
		return present({
			owner,
			scope,
			choices,
			...(root && { scroller: new WeakRef(root) }),
		});
	}
	if (only.kind === "approval") {
		const {
			id: ref,
			approval: { generation },
			prompt,
		} = only;
		const choices = view?.choices;
		present({
			owner,
			scope,
			choices,
			selection: { ref, generation, ...(prompt && { prompt }) },
		});
		return;
	}
	// Native questions and legacy cards keep their original in-room jump or navigation.
	const { id, card } = only;
	dismiss(() => {
		const state = store.getState();
		if (
			state.principal?.id !== owner ||
			!waitingIndex(state, scope).some(
				(row) =>
					row.kind === "native" && row.id === id && row.card.room === card.room,
			)
		)
			return;
		// A lost chip is not a request to navigate from the global list.
		if (root !== undefined && (!root?.isConnected || showCard(root, id)))
			return;
		target = id;
		emit();
		navigate("room", card.room);
	});
}

/** The card a jump left for the room to show; none once it was shown. */
export const useTarget = (): string | undefined => use(() => target);

/** The room showed the card, so the jump is done. */
export function targetShown(id: string): void {
	if (target !== id) return;
	target = undefined;
	emit();
}

/** The room's row that holds the card, if the room shows it. */
export const cardSlot = (
	root: ParentNode | null,
	id: string,
): HTMLElement | undefined =>
	[...(root?.querySelectorAll<HTMLElement>("[data-card]") ?? [])].find(
		(slot) => slot.dataset.card === id,
	);

/** How long a card that was jumped to stays lit. */
const LIT_MS = 1600;

/** Brings the card into the middle of the room, lights it a moment and puts focus on it; false when the room does not show it. */
export function showCard(root: HTMLElement | null, id: string): boolean {
	const slot = cardSlot(root, id);
	if (!slot) return false;
	slot.scrollIntoView?.({
		block: "center",
		behavior: reducedMotion() ? "auto" : "smooth",
	});
	const card = slot.querySelector<HTMLElement>(".prompt") ?? slot;
	card.tabIndex = -1;
	card.focus({ preventScroll: true });
	slot.dataset.lit = "";
	setTimeout(() => delete slot.dataset.lit, LIT_MS);
	return true;
}
