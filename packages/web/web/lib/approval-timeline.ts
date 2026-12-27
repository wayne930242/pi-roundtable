import type { ApprovalDetail } from "../../src/api-types.ts";
import type { ApprovalIndex } from "./approval-index.ts";
import type { NoteSet } from "./pocket-acts.ts";
import type { ChatItem } from "./task-status.ts";
import type { Card } from "./vault-uses.ts";

export type PrimaryItem =
	| ChatItem
	| {
			kind: "approval";
			ref: string;
			approval: ApprovalDetail | undefined;
			prompt?: string;
	  }
	/** What a knight's turn did with the notes. */
	| { kind: "notes"; turn: NoteSet }
	/** A use of a vault note that has ended. */
	| { kind: "use"; card: Card };

/** A projection takes the place of its original slot, including one carried up from a child.
 * Keep the slot's id for visibility tracking, never use it as an operation reference. */
export function withApprovals(
	items: ChatItem[],
	index?: ApprovalIndex,
): PrimaryItem[] {
	if (!index?.inline.size) return items;
	const slots = new Map<string, string>();
	const rest = items.filter((item) => {
		if (item.kind !== "card" || item.card.frame.kind !== "approval")
			return true;
		const ref =
			index.byPrompt.get(item.id)?.ref ?? index.checkingPrompts?.get(item.id);
		if (!ref || !index.inline.has(ref)) return true;
		slots.set(ref, item.id);
		return false;
	});
	const cards = [...index.inline].sort(
		([a, first], [b, second]) => first - second || a.localeCompare(b),
	);
	const result: PrimaryItem[] = [];
	let next = 0;
	const before = (at: number) => {
		let slot = cards[next];
		while (slot && slot[1] < at) {
			const [ref] = slot;
			const prompt = slots.get(ref);
			result.push({
				kind: "approval",
				ref,
				approval: index.byRef.get(ref),
				...(prompt && { prompt }),
			});
			slot = cards[++next];
		}
	};
	for (const item of rest) {
		switch (item.kind) {
			case "task":
				before(Date.parse(item.task.placedAt));
				break;
			case "message":
				before(Date.parse(item.message.at));
				break;
			case "card":
				before(Date.parse(item.card.frame.at ?? ""));
				break;
			default:
				before(Infinity);
		}
		result.push(item);
	}
	before(Infinity);
	return result;
}
