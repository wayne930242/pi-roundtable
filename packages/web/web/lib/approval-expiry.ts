import type { ApprovalDetail } from "../../src/api-types.ts";
import { type ApprovalIndex, isOpen, recheckOpen } from "./approval-index.ts";

export function pastDeadline(card?: ApprovalDetail) {
	return !!card && isOpen(card) && !(Date.parse(card.expiresAt) > Date.now());
}

/** The earliest deadline invalidates local controls before the next read. */
export function scheduleExpiry(
	index: ApprovalIndex,
	current: () => ApprovalIndex | undefined,
	show: (index: ApprovalIndex) => void,
	refresh: () => void,
) {
	const expiry = Math.min(...index.open.map((c) => Date.parse(c.expiresAt)));
	return setTimeout(
		() => {
			const held = current();
			if (held) show(recheckOpen(held, pastDeadline));
			refresh();
		},
		Math.min(2147483647, Math.max(0, expiry - Date.now())),
	);
}
