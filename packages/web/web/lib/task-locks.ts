import { useRef, useState } from "react";
import { ApiFailure } from "./api.ts";
import { store } from "./app-store.ts";
import { MadeBefore } from "./made-before.ts";
import { translate as t } from "./messages.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { type Place, useTrouble } from "./task-place.ts";
import type { TaskSendResult } from "./task-workspace.ts";
import { useWorkVisit } from "./work-return.ts";

/** Who is signed in; nobody while a gate or a refusal stands before the board. */
function signedIn() {
	const { principal, forbidden, gate } = store.getState();
	return forbidden || gate?.length ? undefined : principal?.id;
}

/**
 * The writes that are answered at once. The others wait for a turn to end, which goes on without the
 * page: that a sleeping phone cut off their answer says nothing about them, and the page shows how
 * they are.
 */
const PROMPT = /^(create$|(task|prepare|schedule|stop):)/;

/** One write at a time under each lock, and what those that went wrong say. */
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
	const board = useWorkVisit()?.memory.board;
	const locks = useRef(new Set<string>());
	const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
	const {
		troubles,
		say: tell,
		begin,
		settle,
		move,
	} = useTrouble(here, grant.connected && !failed);
	async function once<T extends TaskSendResult>(
		key: string,
		write: () => Promise<T>,
		onMissing?: () => void,
		/** The form it was sent from says itself what went wrong. */
		quiet = false,
	) {
		if (!grant.active() || locks.current.has(key)) return false;
		locks.current.add(key);
		setBusy(new Set(locks.current));
		const owner = signedIn();
		const revocations = board?.revocations;
		function say(text: string, made = false) {
			if (quiet) return;
			const trouble = { text, at: key, made, place: place() };
			if (grant.active()) return tell(trouble);
			// Cut off by a reconnect, it waits for the same person, who may still see the task then.
			if (!PROMPT.test(key) || owner === undefined || signedIn() !== owner)
				return;
			const holds = ({ task }: Place) =>
				board?.revocations.get(`task:${task}`) ===
				revocations?.get(`task:${task}`);
			tell({ ...trouble, holds });
		}
		begin();
		try {
			const ok = await write();
			if (!ok) say(t("Check the task before trying again."));
			return ok;
		} catch (failure) {
			if (
				grant.active() &&
				failure instanceof ApiFailure &&
				failure.status === 404
			)
				onMissing?.();
			if (onMissing && current() && key !== "create") recheck();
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
		/** What the last one says. */
		error: troubles.at(-1)?.text,
		/** What they all say, each thing once, but for the one a box on the page tells of itself. */
		errors: (noted?: string) => [
			...new Set(
				troubles.filter((one) => one.at !== noted).map((one) => one.text),
			),
		],
		/** What is said where the task of an earlier request stands in the way. */
		madeBefore: troubles.findLast((one) => one.made)?.text,
		clearError: begin,
		settleError: settle,
		moveError: move,
	};
}
