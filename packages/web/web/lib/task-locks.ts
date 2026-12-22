import { useRef, useState } from "react";
import { ApiFailure } from "./api.ts";
import { MadeBefore } from "./made-before.ts";
import { translate as t } from "./messages.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { type Place, useTrouble } from "./task-place.ts";
import type { TaskSendResult } from "./task-workspace.ts";

/** One write at a time under each lock, and what the last one that went wrong says. */
export function useTaskLocks(
	{
		grant,
		refresh,
		recheck,
		failed,
	}: Pick<
		ReturnType<typeof useTaskBook>,
		"grant" | "refresh" | "recheck" | "failed"
	>,
	current: () => boolean,
	/** The page in view, if it is one of the board's. */
	here: Place | undefined,
	/** The page a write that goes wrong now belongs to. */
	place: () => Place,
) {
	const locks = useRef(new Set<string>());
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const {
		trouble,
		say: tell,
		begin,
		settle,
		move,
	} = useTrouble(here, grant.connected && !failed);
	async function once<T extends TaskSendResult>(
		key: string,
		write: () => Promise<T>,
		onMissing?: () => void,
	) {
		if (!grant.active() || locks.current.has(key)) return false;
		locks.current.add(key);
		setBusy(new Set(locks.current));
		const say = (text: string, made = false) =>
			tell({ text, at: key, made, place: place() });
		begin();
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
					failure instanceof MadeBefore
						? failure.message
						: failure instanceof ApiFailure && failure.status === 409
							? t("This task changed. Check it before trying again.")
							: t("Check the task before trying again."),
					failure instanceof MadeBefore,
				);
			return false;
		} finally {
			locks.current.delete(key);
			setBusy(new Set(locks.current));
			if (grant.active()) refresh();
		}
	}
	return {
		once,
		busy,
		error: trouble?.text,
		/** The lock of the write that `error` is about. */
		errorAt: trouble?.at,
		/** What `error` says where the task of an earlier request stands in the way. */
		madeBefore: trouble?.made ? trouble.text : undefined,
		clearError: begin,
		settleError: settle,
		moveError: move,
	};
}
