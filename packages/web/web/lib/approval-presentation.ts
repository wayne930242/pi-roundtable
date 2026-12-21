import type {
	ApprovalDetail,
	PromptWording,
	TaskStatusCardView,
} from "../../src/api-types.ts";
import { isOpen, matchesTask, sourceRoom } from "./approval-index.ts";
import { translate as t } from "./messages.ts";
import type { RoomsState } from "./rooms-types.ts";

/** Only decorate from a proven room or the very same assignment. Never join by a display name. */
export function approvalSource(
	card: ApprovalDetail,
	rooms: RoomsState["rooms"],
	tasks?: readonly TaskStatusCardView[],
	owner?: string,
) {
	if (card.kind === "live" && card.revision === 2) return;
	const presenter = card.kind === "managed" ? card.presenter : card.source;
	const origin = card.kind === "managed" ? card.origin : undefined;
	if (origin?.kind === "personal")
		return { presenter, label: `${presenter} · ${t("Personal schedule")}` };
	if (origin?.kind === "task") {
		const task = tasks?.find(
			(row) =>
				owner !== undefined &&
				row.agent === origin.agent &&
				matchesTask(origin, { ...row, owner }),
		);
		const name = task
			? task.title.trim() || t("Untitled task")
			: t("Task {id}", { id: origin.taskId });
		return {
			presenter,
			label: [
				presenter,
				name,
				task?.conversationNumber &&
					t("Conversation {number}", { number: task.conversationNumber }),
				origin.standing && t("Standing task"),
			]
				.filter(Boolean)
				.join(" · "),
			character: task?.character,
		};
	}
	const room = sourceRoom(card);
	const view = room ? rooms[room]?.view : undefined;
	const seat = origin?.kind === "web" ? origin.seat : undefined;
	const label = [
		presenter,
		seat !== presenter && seat,
		view?.displayName !== presenter && view?.displayName,
		origin?.kind === "web" && origin.scheduled && t("Scheduled run"),
	]
		.filter(Boolean)
		.join(" · ");
	return {
		presenter,
		label,
		character: view?.kind === "agent" ? view.character : undefined,
	};
}

interface Status {
	label: string;
	at?: string | undefined;
	note?: string | undefined;
}
const approved = () =>
	t("Approval is not a result. Check the source for the outcome.");
export function approvalStatus(
	card: ApprovalDetail,
	wording?: PromptWording,
): Status {
	if (isOpen(card)) return { label: t("Awaiting approval") };
	if (card.kind === "live") {
		const labels = {
			approved: wording?.approved ?? t("Approved"),
			declined: wording?.declined ?? t("Declined"),
			expired: t("Expired"),
			cancelled: t("Cancelled"),
			withdrawn: t("Withdrawn"),
		};
		return {
			label: [labels[card.outcome], card.by].filter(Boolean).join(" · "),
			at: card.closedAt,
			note: card.outcome === "approved" ? approved() : undefined,
		};
	}
	const decision = card.decision;
	const action =
		decision?.choice === "approve"
			? (wording?.approved ?? t("Approved"))
			: decision?.choice === "decline"
				? (wording?.declined ?? t("Declined"))
				: undefined;
	const phases = {
		open: t("Awaiting approval"),
		declined: t("Declined"),
		expired: t("Expired"),
		withdrawn: t("Withdrawn"),
		cancelled: t("Cancelled"),
		stale: t("No longer available"),
		queued: t("Queued for execution"),
		dispatched: t("In progress"),
		stopped: t("Stopped"),
		stopping: t("Stopping operation…"),
		succeeded: t("Operation succeeded"),
		failed: t("Operation failed"),
		unknown: t("Result unknown"),
	};
	const phase = phases[card.phase];
	return {
		label: action ?? phase,
		at: decision?.at ?? card.stoppedAt,
		note:
			action && card.phase !== "declined"
				? [
						phase,
						...(card.phase === "queued" || card.phase === "dispatched"
							? [approved()]
							: []),
					].join(" · ")
				: undefined,
	};
}
