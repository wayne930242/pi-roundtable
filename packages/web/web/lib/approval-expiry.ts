import { type ApprovalIndex, recheckOpen } from "./approval-index.ts";

/** The earliest deadline invalidates local controls before the next read. */
export function scheduleExpiry(
	index: ApprovalIndex,
	current: () => ApprovalIndex | undefined,
	show: (index: ApprovalIndex) => void,
	refresh: () => void,
) {
	if (!index.open.length) return;
	const expiry = Math.min(...index.open.map((c) => Date.parse(c.expiresAt)));
	return setTimeout(
		() => {
			const held = current();
			if (held)
				show(
					recheckOpen(held, (card) => Date.parse(card.expiresAt) <= Date.now()),
				);
			refresh();
		},
		Math.min(2147483647, Math.max(0, expiry - Date.now())),
	);
}
