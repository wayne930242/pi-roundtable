import type { TransactionSQL } from "bun";
import { checkErrand, type Errand } from "./errands.ts";
import { checkDelivery, type Delivery } from "./inbox-delivery.ts";
import type { LiveLink } from "./reads.ts";

/** Input nobody typed: posts from the task's Webhook inbox, a due schedule or a delegated report.
 * Its handoff enters the history in the transaction that dispatches it. */
export type Arrival = Delivery | Errand;

export function isErrand(arrival: Arrival | undefined): arrival is Errand {
	return arrival !== undefined && "spent" in arrival;
}

/** With a lease, at the locked dispatch: spends the arrival. */
export function checkArrival(
	tx: TransactionSQL,
	arrival: Arrival,
	row: LiveLink,
	lease?: string,
) {
	return isErrand(arrival)
		? checkErrand(tx, arrival, row, lease)
		: checkDelivery(tx, arrival, row, lease);
}

/** An explicit Stop after publication can win just before model dispatch. Do not automatically
 * wake that batch again. An errand has no receipt to retire: its caller sees the stopped turn. */
export async function stopArrival(
	tx: TransactionSQL,
	arrival: Arrival,
	lease: string,
) {
	if (isErrand(arrival)) return;
	const { ordinals, conversationId } = arrival;
	await tx`UPDATE ledger_task_inbox SET stopped_by=${lease} WHERE ordinal IN ${tx(ordinals)} AND preferred=${conversationId} AND dispatched IS NULL AND stopped_by IS NULL`;
}
