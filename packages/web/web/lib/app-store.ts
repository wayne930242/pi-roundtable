import { useRef, useSyncExternalStore } from "react";
import { ApprovalClient } from "./approval-client.ts";
import { signInForNotes } from "./pocket-device.ts";
import { type Action, initialState, type RoomsState, reduce } from "./rooms.ts";

/** The owner app's state, one for the page. Pages read it through `useSelector`. */
class Store {
	#state: RoomsState = initialState();
	readonly #listeners = new Set<() => void>();

	getState = (): RoomsState => this.#state;

	readonly approvals = new ApprovalClient(this.getState, (approvals) => {
		if (approvals === this.#state.approvals) return;
		this.#state = { ...this.#state, approvals };
		for (const listener of this.#listeners) listener();
	});

	subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	};

	dispatch = (action: Action): void => {
		// What another login left of its notebook goes before any part of the page hears who signed in.
		if (action.type === "ready") signInForNotes(action.principal);
		const previous = this.#state;
		const next = reduce(previous, action);
		this.#state = next;
		// Observe even content-free frames, before any route can read a new login.
		this.approvals.receive(action);
		if (next === previous || this.#state !== next) return;
		for (const listener of this.#listeners) listener();
	};
}

export const store = new Store();

const shallow = (a: unknown, b: unknown): boolean => {
	if (Object.is(a, b)) return true;
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null
	)
		return false;
	const left = Object.entries(a);
	const right = Object.entries(b);
	return (
		left.length === right.length &&
		left.every(([key, value]) =>
			Object.is(value, (b as Record<string, unknown>)[key]),
		)
	);
};

/**
 * What `select` picks out of the state; the component renders again only when the pick changes
 * (compared one level deep), so a streamed word in one room does not redraw the others.
 */
export function useSelector<T>(
	select: (state: RoomsState) => T,
	/** Names what `select` closes over, so a change of it picks again even when the state did not change. */
	inputs = "",
): T {
	const last = useRef<{ state: RoomsState; inputs: string; value: T }>(
		undefined,
	);
	const snapshot = (): T => {
		const state = store.getState();
		const previous = last.current;
		if (previous && previous.state === state && previous.inputs === inputs)
			return previous.value;
		const value = select(state);
		const kept =
			previous && shallow(previous.value, value) ? previous.value : value;
		last.current = { state, inputs, value: kept };
		return kept;
	};
	return useSyncExternalStore(store.subscribe, snapshot, snapshot);
}
