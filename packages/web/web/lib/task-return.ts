import { useLayoutEffect } from "react";
import type { CampaignLink } from "./campaign-link.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { targetOf } from "./task-view.ts";
import { hasStandingBoard } from "./todo-board.ts";
import { taskMemory, useWorkVisit } from "./work-return.ts";
import type { SegmentLink } from "./work-segment.ts";

/** Return from Files to the authorized pane, never an overview's implicit latest chat. */
export function useTaskReturn(
	data: ReturnType<typeof useTaskBook>,
	campaign: CampaignLink | undefined,
	segment: SegmentLink | undefined,
	rail: boolean,
	/** The list is what shows, whatever is still drawn of the page before it. */
	listed = false,
	/** A tab beside the conversation is what is open. */
	about = false,
) {
	const visit = useWorkVisit();
	const memory = visit?.memory;
	const fromHome = visit?.fromHome;
	const { book, task, denied } = data;
	const session = data.standingOverview ? undefined : data.session;
	const supported =
		!campaign?.todo || (book?.campaigns && book.todos === true && !data.failed);
	const remember =
		supported &&
		(campaign?.todo?.kind !== "standing" || (task && hasStandingBoard(task)));
	useLayoutEffect(() => {
		if (!memory) return;
		if (denied) {
			memory.board = taskMemory();
			memory.last = { pane: "" };
		} else if (rail) return;
		else if (listed) memory.last = { pane: "tasks" };
		else if (segment) memory.last = { pane: "segment", link: segment };
		else if (task && remember && (!campaign?.conversationId || session)) {
			memory.last = {
				pane: "tasks",
				taskId: task.id,
				...(fromHome === task.id && { fromHome: true as const }),
				...(about && { about: true as const }),
				...(campaign && { campaigns: true as const, todo: campaign.todo }),
				...(session && {
					session: { ...targetOf(session), agent: session.agent },
				}),
			};
		} else memory.last = { pane: "tasks" };
	}, [
		memory,
		denied,
		task,
		session,
		segment,
		rail,
		campaign,
		remember,
		fromHome,
		listed,
		about,
	]);
	return supported;
}
