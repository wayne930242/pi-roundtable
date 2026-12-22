import { createContext, useEffect, useState } from "react";
import type {
	ServerFrame,
	TaskStatusCardView,
	TaskStatusView,
} from "../../src/api-types.ts";
import { ApiFailure, taskRequest } from "./api.ts";
import { store, useSelector } from "./app-store.ts";
import { frameListeners, invalidatesTasks } from "./frame-taps.ts";
import type { TimelineItem } from "./rooms.ts";

type Card = TaskStatusCardView;
const EMPTY: readonly Card[] = [];
/** Whether the cards are an answer of the host, and not what stands in until one comes. */
export const statusKnown = (cards: readonly Card[]) => cards !== EMPTY;

/** The primary conversation and its rail or drawer share one owner subscription. */
export const PrimaryStatus = createContext<readonly Card[] | undefined>(
	undefined,
);

/** The response owns membership; the last accepted placement owns the position until it advances. */
export function taskSnapshot(
	previous: readonly Card[],
	incoming: readonly Card[],
): Card[] {
	const held = new Map(previous.map((card) => [card.conversationId, card]));
	const next = new Map<string, Card>();
	for (const card of incoming) {
		const id = card.conversationId;
		if (!id) continue;
		const old = next.get(id) ?? held.get(id);
		if (!old) next.set(id, card);
		else if (card.revision < old.revision || card.placement < old.placement)
			next.set(id, old);
		else if (old.placement === card.placement)
			next.set(id, { ...card, placedAt: old.placedAt });
		else next.set(id, card);
	}
	return [...next.values()].sort(
		(a, b) =>
			Date.parse(a.placedAt) - Date.parse(b.placedAt) ||
			a.placement - b.placement ||
			(a.conversationId < b.conversationId ? -1 : 1),
	);
}

/** The owner snapshot stays local to this mounted chat. No message, prompt or unread state is written. */
export function useTaskStatus(enabled: boolean): readonly Card[] {
	const { owner, connects, connected } = useSelector((state) => ({
		owner: state.principal?.id,
		connects: state.connects,
		connected:
			state.connection === "open" && !state.forbidden && !state.gate?.length,
	}));
	const [snapshot, setSnapshot] = useState<{
		owner: string;
		connects: number;
		cards: readonly Card[];
	}>();
	// A ready frame starts a fresh request sequence even if it names the same person.
	useEffect(() => {
		if (!enabled || !owner || !connected) return;
		const controller = new AbortController();
		let asked = 0;
		let taken = 0;
		let retry: ReturnType<typeof setTimeout> | undefined;
		let delay = 1000;
		const current = () =>
			!controller.signal.aborted && store.getState().connects === connects;
		const refresh = async () => {
			clearTimeout(retry);
			const sequence = ++asked;
			let incoming: readonly Card[];
			try {
				const result = await taskRequest<TaskStatusView>(
					owner,
					"tasks/status",
					{
						signal: controller.signal,
					},
				);
				incoming = result.cards;
			} catch (failure) {
				const status =
					failure instanceof ApiFailure ? failure.status : undefined;
				if (!status || status >= 500 || status === 408 || status === 429) {
					// The last invalidation may be the only one. Keep the snapshot until a real answer.
					if (current() && sequence === asked) {
						// A list that waits for the first answer goes on without it.
						setSnapshot((held) =>
							held?.owner === owner && held.connects === connects
								? held
								: { owner, connects, cards: [] },
						);
						retry = setTimeout(refresh, delay);
						delay = Math.min(30_000, 2 * delay);
					}
					return;
				}
				incoming = EMPTY;
			}
			if (!current() || sequence < taken) return;
			taken = sequence;
			delay = 1000;
			setSnapshot((held) => ({
				owner,
				connects,
				cards: taskSnapshot(
					held?.owner === owner && held.connects === connects
						? held.cards
						: EMPTY,
					incoming,
				),
			}));
		};
		const listen = (frame: ServerFrame) => {
			if (invalidatesTasks(frame)) void refresh();
		};
		frameListeners.add(listen);
		void refresh();
		return () => {
			clearTimeout(retry);
			controller.abort();
			frameListeners.delete(listen);
		};
	}, [enabled, owner, connects, connected]);
	return enabled &&
		connected &&
		snapshot &&
		snapshot.owner === owner &&
		snapshot.connects === connects
		? snapshot.cards
		: EMPTY;
}

export type ChatItem = TimelineItem | { kind: "task"; task: Card };

/** Merge by the server clock without reordering the existing log. Pending and live rows stay last. */
export function withTaskStatus(
	items: TimelineItem[],
	cards: readonly Card[],
): ChatItem[] {
	if (!cards.length) return items;
	const merged: ChatItem[] = [];
	let index = 0;
	const before = (at: number) => {
		let card = cards[index];
		while (card && Date.parse(card.placedAt) < at) {
			merged.push({ kind: "task", task: card });
			card = cards[++index];
		}
	};
	for (const item of items) {
		if (item.kind === "message") before(Date.parse(item.message.at));
		else if (item.kind === "card") before(Date.parse(item.card.frame.at ?? ""));
		else before(Infinity);
		merged.push(item);
	}
	before(Infinity);
	return merged;
}
