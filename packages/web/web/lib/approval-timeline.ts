import type { ApprovalDetail } from "../../src/api-types.ts";
import type { ApprovalIndex } from "./approval-index.ts";
import type { ChatItem } from "./task-status.ts";

export type PrimaryItem =
	| ChatItem
	| { kind: "approval"; approval: ApprovalDetail; prompt?: string };

/** A projection takes the place of its original slot, including one carried up from a child.
 * Keep the slot's id for visibility tracking, never use it as an operation reference. */
export function withApprovals(
	items: ChatItem[],
	index?: ApprovalIndex,
): PrimaryItem[] {
	if (!index?.inline.size) return items;
	const time = (card: ApprovalDetail) => index.inline.get(card.ref) ?? Infinity;
	const slots = new Map<string, string>();
	const rest = items.filter((item) => {
		if (item.kind !== "card" || item.card.frame.kind !== "approval")
			return true;
		const card = index.byPrompt.get(item.id);
		if (!card || !index.inline.has(card.ref)) return true;
		slots.set(card.ref, item.id);
		return false;
	});
	const cards = [...index.byRef.values()]
		.filter((card) => index.inline.has(card.ref))
		.sort((a, b) => time(a) - time(b) || a.ref.localeCompare(b.ref));
	const result: PrimaryItem[] = [];
	let next = 0;
	const before = (at: number) => {
		let approval = cards[next];
		while (approval && time(approval) < at) {
			const prompt = slots.get(approval.ref);
			result.push({ kind: "approval", approval, ...(prompt && { prompt }) });
			approval = cards[++next];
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
