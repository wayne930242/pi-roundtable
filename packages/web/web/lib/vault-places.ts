import type { ReactNode } from "react";
import type { PrimaryItem } from "./approval-timeline.ts";
import type { Card } from "./vault-uses.ts";

/** The uses that ended in this visit, and how a conversation draws one. */
export interface EndedUses {
	cards: readonly Card[];
	draw(card: Card): ReactNode;
}

/** An ended use stands where it was asked for: above the answer it went into, and above what was said later. */
export function withUses(
	items: PrimaryItem[],
	cards: readonly Card[],
): PrimaryItem[] {
	if (!cards.length) return items;
	const rest = cards
		.map((card) => ({ card, at: Date.parse(card.use.createdAt) }))
		.sort((a, b) => a.at - b.at);
	const result: PrimaryItem[] = [];
	const before = (at: number) => {
		while (rest[0] && rest[0].at < at)
			result.push({ kind: "use", card: (rest.shift() as { card: Card }).card });
	};
	for (const item of items) {
		if (item.kind === "message") before(Date.parse(item.message.at));
		else if (item.kind === "live" || item.kind === "pending") before(Infinity);
		result.push(item);
	}
	before(Infinity);
	return result;
}
