import { useMemo, useState } from "react";
import { useSelector } from "./app-store.ts";
import { campaignLink } from "./campaign-link.ts";
import { openListing } from "./column-pages.ts";
import { useConfig } from "./config.ts";
import { useMedia } from "./media.ts";
import { translate as t } from "./messages.ts";
import { listedCoordinatorName } from "./primary-chat.ts";
import { navigate } from "./router.ts";
import { useStandingProposal } from "./standing-proposal.ts";
import { useTaskBook } from "./task-board-reads.ts";
import { useTaskWrites } from "./task-board-writes.ts";
import { useTaskReturn } from "./task-return.ts";
import { useTaskSheet } from "./task-sheet.ts";
import { keyForTask } from "./task-view.ts";
import type { TaskAction } from "./task-workspace.ts";
import { useWorkVisit } from "./work-return.ts";
import { segmentLink } from "./work-segment.ts";

/** What an address of the board opens, everything read for it, and what can be done there. */
export function useBoard({
	owner,
	routeKey,
	rail = false,
	steady,
}: {
	owner: string;
	routeKey: string | undefined;
	/** Only the list, beside a room. */
	rail?: boolean;
	/** The shell that keeps the board mounted. */
	steady?: { open: boolean; forming(open: boolean): void } | undefined;
}) {
	const phone = useMedia("(max-width: 1023px)");
	const config = useConfig();
	const mainLabel = useSelector((state) => {
		if (config.app?.legacyNavigation) return t("Back");
		return listedCoordinatorName(state) || t("Back");
	});
	const visit = useWorkVisit();
	const memory = visit?.memory;
	const segment = useMemo(() => segmentLink(routeKey), [routeKey]);
	const campaign = useMemo(
		() => (rail ? undefined : campaignLink(routeKey)),
		[rail, routeKey],
	);
	const [segmentRetry, retrySegment] = useState(0);
	const data = useTaskBook(
		owner,
		segment || rail
			? undefined
			: campaign
				? `task:${campaign.taskId}`
				: (visit?.routeKey ?? routeKey),
		rail,
		campaign,
		steady && openListing,
	);
	const { task, history } = data;
	const supported = useTaskReturn(
		data,
		campaign,
		segment,
		rail || steady?.open === false,
	);
	const { sheet, setSheet, blank, close, latest } = useTaskSheet(
		routeKey,
		phone,
		rail ? "rail" : steady?.forming,
	);
	const flow = sheet?.mode === "new" ? sheet.flow : undefined;
	const writes = useTaskWrites(data, routeKey, sheet);
	const standing = useStandingProposal(
		data,
		routeKey,
		!rail &&
			!sheet &&
			(!campaign || !!campaign.conversationId) &&
			!(history && "error" in history),
	);
	// Retain local form state, not its DOM, while this exact assignment is rechecked.
	const suspended = data.checking || (!task && !data.detail && !data.failed);
	if (
		sheet &&
		sheet.mode !== "create" &&
		(sheet.routeKey !== routeKey ||
			(sheet.mode !== "new" &&
				!suspended &&
				(sheet.original.id !== task?.id ||
					sheet.original.assignmentVersion !== task.assignmentVersion)))
	)
		close();
	function action(input: TaskAction) {
		switch (input.kind) {
			case "main":
				return navigate("");
			case "back":
				return navigate("tasks");
			case "blank":
				return blank();
			case "switch":
			case "open":
				return navigate("tasks", keyForTask(input.selection));
			case "stop":
				return writes.stop(input.target);
			case "assign":
			case "menu":
				if (task && task.id === input.taskId)
					setSheet({
						mode: input.kind,
						original: task,
						routeKey,
						promoted: input.kind === "menu" ? input.promoted : undefined,
					});
				return;
			case "new":
			case "start":
				if (
					task?.id === input.taskId &&
					task.assignmentVersion === input.assignmentVersion
				) {
					if (input.kind === "new") void writes.prepare();
					else void writes.start(input.target);
				}
		}
	}
	return {
		phone,
		mainLabel,
		visit,
		memory,
		data,
		segment,
		segmentRetry,
		retrySegment,
		campaign,
		supported,
		sheet,
		setSheet,
		blank,
		close,
		latest,
		flow,
		writes,
		standing,
		suspended,
		action,
	};
}
