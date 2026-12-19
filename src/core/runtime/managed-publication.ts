import { InvalidOperation } from "./approval-record.ts";
import type { ManagedAuthority } from "./managed-authority.ts";
import type { ManagedControls } from "./managed-controls.ts";
import {
	type Captured,
	closeGrace,
	retired,
	type Stage,
} from "./managed-origin.ts";
import type { RecordOfCall } from "./managed-record.ts";
import { admitPublication } from "./managed-reservations.ts";

export async function publishStage(
	stage: Stage,
	controls: ManagedControls,
	authority: ManagedAuthority,
) {
	const calls = [...stage.calls],
		signal = stage.abort.signal;
	if (!calls.length) return;
	const { store } = controls;
	const committed = await controls.transaction(async (tx) => {
		const inserted = [];
		const siblings = new Set<string>();
		for (const captured of calls) {
			if (retired(captured)) continue;
			const legacy = await authority.sessions.legacyFence(captured.binding);
			if (!legacy()) continue;
			const proven = await authority.publish(tx, captured, signal);
			if (
				!proven ||
				!(await admitPublication(tx, captured.binding, {
					stage: captured.reservation,
					siblings,
				})) ||
				!legacy()
			)
				continue;
			const current = () => legacy() && proven();
			const op = await store.publish(tx, captured.binding, async () =>
				current(),
			);
			if (!op && retired(captured)) continue;
			if (!op) throw new InvalidOperation();
			siblings.add(op.key.ref);
			inserted.push({ op, captured, current, legacy });
		}
		// Per-call withdrawal is not an origin failure. A denied source, reset
		// or database error still rolls back publication of the entire turn.
		const live = new Map<Captured, { op: RecordOfCall; legacy(): boolean }>();
		for (const { op, captured, current, legacy } of inserted) {
			if (retired(captured)) await store.close(tx, op.key, "withdraw");
			else if (!current()) throw new InvalidOperation();
			else live.set(captured, { op, legacy });
		}
		if (
			signal.aborted ||
			controls.closed ||
			inserted.some(({ captured, current }) => !retired(captured) && !current())
		)
			throw new InvalidOperation();
		return live;
	});
	const withdrawn: RecordOfCall[] = [];
	for (const captured of calls) {
		const published = committed.get(captured);
		const op = published?.op;
		if (stage.take(captured)) {
			if (op && published.legacy() && !controls.closed && !retired(captured)) {
				controls.bind(op, captured);
				// A sibling withdrawal may still reject. Record only the exact handoffs,
				// never the control ID, a pending row, or a refused native prompt.
				if (controls.captured(op) === captured) {
					const { ref, generation } = op.key;
					stage.published.push({ ref, generation });
				}
				continue;
			}
			captured.hold.stop();
			closeGrace(captured.grace);
		}
		// Discard or withdrawal during the COMMIT reply: only the durable
		// row remains. Finish all handoffs before awaiting any cleanup.
		if (op) withdrawn.push(op);
	}
	// A withdrawal error cannot roll back publication. Finish the other
	// withdrawals and notify observers before reporting the first error.
	let failure: { error: unknown } | undefined;
	for (const op of withdrawn) {
		try {
			await controls.close(op, "withdraw");
		} catch (error) {
			failure ??= { error };
		}
	}
	// A peer may have cancelled during the publication COMMIT reply.
	// A failed refresh cannot roll back an already published origin.
	if (calls.some((captured) => captured.grace))
		await controls.candidates().catch(() => undefined);
	controls.invalidate();
	if (failure) throw failure.error;
}
