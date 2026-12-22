import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSelector } from "./app-store.ts";
import { campaignLink } from "./campaign-link.ts";
import { openListing } from "./column-pages.ts";
import { useConfig } from "./config.ts";
import { useMedia } from "./media.ts";
import { translate as t } from "./messages.ts";
import { aboutLink } from "./page-tab.ts";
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
	routeKey: address,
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
	// The steady shell goes back to the list by moving the page away, so what was open stays drawn on it.
	const last = useRef(address);
	useLayoutEffect(() => {
		if (address !== undefined) last.current = address;
	}, [address]);
	const routeKey = address ?? (steady ? last.current : undefined);
	const segment = useMemo(() => segmentLink(routeKey), [routeKey]);
	const about = steady && aboutLink(routeKey);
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
				: about
					? `task:${about}`
					: (visit?.routeKey ?? routeKey),
		rail,
		campaign,
		steady && openListing,
		steady && { talk: !segment && !campaign && !about },
	);
	const { task, history } = data;
	const supported = useTaskReturn(
		data,
		campaign,
		segment,
		rail || steady?.open === false,
		steady && address === undefined,
		!!about,
	);
	const { sheet, setSheet, blank, close, latest } = useTaskSheet(
		address,
		// The steady shell asks for a new task in a sheet at any width.
		phone || !!steady,
		rail ? "rail" : steady?.forming,
	);
	const flow = sheet?.mode === "new" ? sheet.flow : undefined;
	/** The page in view, on which what went wrong there is told. */
	function place() {
		if (steady?.open === false) return;
		// In the steady shell a new task's form stands where the page would, and the list alone shows none.
		if (
			steady &&
			sheet?.mode === "new" &&
			sheet.routeKey === address &&
			sheet.panel.kind !== "choose"
		)
			return { key: sheet.flow };
		if (address === undefined) return steady ? undefined : { key: address };
		const open = steady ? data.talk && data.present : data.session;
		return {
			key: address,
			task: about || campaign?.taskId || data.glance?.id,
			conversation: (campaign ?? open)?.conversationId,
		};
	}
	// Beside the conversation the head of the page still acts on the one that would open.
	const beside = steady && !data.talk && !campaign?.conversationId;
	const writes = useTaskWrites(
		beside ? { ...data, session: task && data.present } : data,
		address,
		sheet,
		place(),
	);
	const standing = useStandingProposal(
		data,
		routeKey,
		!rail &&
			(steady ? sheet?.mode !== "new" : !sheet) &&
			(!campaign || !!campaign.conversationId) &&
			!(history && "error" in history),
	);
	// Retain local form state, not its DOM, while this exact assignment is rechecked.
	const suspended = data.checking || (!task && !data.detail && !data.failed);
	if (
		sheet &&
		sheet.mode !== "create" &&
		(sheet.routeKey !== address ||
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
						routeKey: address,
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
		/** What is drawn: the address, or in the steady shell the one before the list. */
		routeKey,
		address,
		about,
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
