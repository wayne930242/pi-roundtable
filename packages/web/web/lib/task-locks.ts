import { useCallback, useRef, useState } from "react";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import type { TaskSendResult } from "./task-workspace.ts";

/** One write at a time under each lock, and what the last one that went wrong says. */
export function useTaskLocks(
	{
		grant,
		refresh,
		recheck,
	}: Pick<ReturnType<typeof useTaskBook>, "grant" | "refresh" | "recheck">,
	current: () => boolean,
) {
	const locks = useRef(new Set<string>());
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const [trouble, setTrouble] = useState<{ text: string; at: string }>();
	async function once<T extends TaskSendResult>(
		key: string,
		write: () => Promise<T>,
		onMissing?: () => void,
	) {
		if (!grant.active() || locks.current.has(key)) return false;
		locks.current.add(key);
		setBusy(new Set(locks.current));
		const say = (text: string) => setTrouble({ text, at: key });
		setTrouble(undefined);
		try {
			const ok = await write();
			if (!ok && grant.active()) say(t("Check the task before trying again."));
			return ok;
		} catch (failure) {
			if (
				grant.active() &&
				failure instanceof ApiFailure &&
				failure.status === 404
			)
				onMissing?.();
			if (onMissing && current() && key !== "create") recheck();
			if (grant.active())
				say(
					failure instanceof ApiFailure && failure.status === 409
						? t("This task changed. Check it before trying again.")
						: t("Check the task before trying again."),
				);
			return false;
		} finally {
			locks.current.delete(key);
			setBusy(new Set(locks.current));
			if (grant.active()) refresh();
		}
	}
	/** Clears it all, or only what went wrong under one lock. */
	const clearError = useCallback(
		(key?: string) =>
			setTrouble((held) =>
				key === undefined || held?.at === key ? undefined : held,
			),
		[],
	);
	return { once, busy, error: trouble?.text, errorAt: trouble?.at, clearError };
}
