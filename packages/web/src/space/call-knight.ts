import type { TransactionSQL } from "bun";
import {
	type LedgerTask,
	type Speaker,
	TaskLedgerError,
	type TaskLedgerView,
	type TaskStatusCard,
} from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import type { SpaceAccess } from "./access.ts";

/** Who calls a knight, and his tasks. */
export interface Caller {
	book: TaskLedgerView;
	speaker: Speaker;
}

/** How long a conversation nobody spoke in may still have its knight on the way, called by another process. */
const CALLED_MS = 120_000;

/** The knight may be on the way into the newest conversation of this task. */
export function onTheWay({ sessions }: Pick<LedgerTask, "sessions">): boolean {
	const last = sessions.at(-1);
	return !!last && Date.now() - last.createdAt.getTime() < CALLED_MS;
}

/**
 * Its turn was reserved and nobody ever had one: the host went away, or the login ended, before the
 * knight came. One that he has given to another knight since, or made a standing one, is his to start.
 */
export const neverHad = (
	{ id, status, work, assignee, standing }: LedgerTask,
	cards: readonly TaskStatusCard[],
): boolean =>
	status === "open" &&
	!standing &&
	work?.initial !== undefined &&
	work.initial.agent === assignee &&
	!cards.some(({ taskId }) => taskId === id);

/** Whether anybody ever had a turn of this task, as it is in this transaction. */
async function hasBegun(tx: TransactionSQL, task: string): Promise<boolean> {
	const [row]: { begun: boolean }[] = await tx`SELECT EXISTS (
		SELECT 1 FROM ledger_status_cards JOIN ledger_events USING (conversation_id)
		WHERE task_id = ${task}) AS begun`;
	return row?.begun !== false;
}

/** Calls the knight of a task that nobody has come for, with the login asked again until its turn starts. */
export async function callKnight(
	id: string,
	{ book, speaker }: Caller,
	access: SpaceAccess,
	team: OwnerAppOptions["agents"]["team"],
): Promise<void> {
	await access.recheck();
	const task = await book.get(id);
	// Its owner may have started it on the board, or put it away.
	if (!task?.work || task.status !== "open") return;
	// Made with a check it waits for its owner, who then starts it on the task's page.
	if (task.check?.fresh) return;
	const guard = {
		// The ledger starts a turn once, whatever the id; the page's own names the press.
		requestId: crypto.randomUUID(),
		recheck: () => access.recheck(),
		veto: access.veto,
		async checkSession(tx: TransactionSQL) {
			await access.check(tx);
			return true;
		},
	};
	if (!task.work.initial) {
		await book.startDraft(task, guard);
		return;
	}
	if (onTheWay(task) || !neverHad(task, await book.statusCards())) return;
	const open = team.taskConversation?.bind(team);
	const submit = team.taskConversation?.withSubmission;
	if (!open || !submit) throw new TaskLedgerError("denied");
	// A draft is started once. Given to its knight anew it has a conversation of its own, and whoever
	// may still be about to begin in the old one, also in another process, is refused there.
	const held = { lock: guard.checkSession, veto: guard.veto };
	const { assignee: agent, handoff, description } = task;
	let begun = false;
	const given = await book
		.change(
			task,
			{ kind: "assign", agent, handoff },
			{
				...held,
				// The task is locked here, and a turn begins under the same lock: one that began at the
				// last moment has it, and nothing of the task changes.
				async lock(tx) {
					begun = await hasBegun(tx, id);
					return !begun && guard.checkSession(tx);
				},
			},
		)
		.catch((error: unknown) => {
			if (!begun) throw error;
		});
	if (!given) return;
	const { sessions, version } = await book.change(
		given,
		{ kind: "newSession" },
		held,
	);
	const conversationId = sessions.at(-1)?.conversationId;
	if (!conversationId) throw new TaskLedgerError("conflict");
	await submit(
		speaker,
		book,
		{
			...guard,
			taskId: id,
			conversationId,
			version,
			resume: false,
			requireUnclosed: true,
		},
		async (admitted) => {
			const conversation = await open(speaker, book, conversationId);
			return conversation.handoff(
				description,
				guard.recheck,
				(seen) => guard.veto() || seen !== admitted,
				guard.requestId,
			);
		},
	);
}
