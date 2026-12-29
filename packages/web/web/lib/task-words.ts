import type {
	TaskCheckView,
	TaskStatusCardView,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { when } from "./format.ts";
import { translate as t } from "./messages.ts";

// How a task stands, in words. The task column, the head of a task's page, the card of the
// coordinator's conversation and the chip of a note all take them from here, so they agree.

/** How a conversation stands by the last word of its knight's turn. */
export type TurnState = "working" | "waiting" | "failed" | "paused";

export function turnState(
	status: TaskStatusCardView["status"] | undefined,
): TurnState {
	switch (status) {
		case "running":
		case "using-tool":
		case "writing":
			return "working";
		case "waiting":
			return "waiting";
		case "blocked":
			return "failed";
		default:
			return "paused";
	}
}

/** What several conversations come to: one that needs the person, else one that works. */
export const strongest = (states: readonly TurnState[]): TurnState =>
	(["waiting", "failed", "working"] as const).find((one) =>
		states.includes(one),
	) ?? "paused";

/** What a task wants of the person. A turn that ended with an error asked nothing. */
export type Ask = "answer" | "approval" | "decision" | "failed" | "unchecked";

export function askOf(task: {
	state: string;
	/** A card to approve waits in it. */
	approval?: boolean | undefined;
	/** A request to make it a standing task waits for the person. */
	decision?: boolean | undefined;
	/** The coordinator's look at it, or at a request for it. */
	check?: Pick<TaskCheckView, "state"> | undefined;
}): Ask | undefined {
	if (task.approval) return "approval";
	if (task.state === "waiting") return "answer";
	if (task.state === "failed") return "failed";
	if (task.check?.state === "failed") return "unchecked";
	return task.decision || task.check?.state === "reviewed"
		? "decision"
		: undefined;
}

export function askWords(ask: Ask): string {
	switch (ask) {
		case "answer":
			return t("Waiting for your answer");
		case "approval":
			return t("Waiting for your approval");
		case "decision":
			return t("Your decision");
		case "failed":
			return t("Stopped by an error");
		case "unchecked":
			return t("The check did not finish");
	}
}

/** When a standing task goes out next, in its own time zone. */
export function standingWords(
	{
		nextRun,
		nextRunZone,
		standingSummary: held,
	}: Pick<TaskSummaryView, "nextRun" | "nextRunZone" | "standingSummary">,
	zone: string,
): string {
	return nextRun
		? t("next {when}", {
				when: when(nextRun, held?.timeZone ?? nextRunZone ?? zone),
			})
		: nextRun === null
			? t("No next run")
			: t("Standing task");
}

/** The same of what the host tells of a task on its card and on a note: only a standing one has `nextRun`. */
export const nextWords = (
	task: Pick<TaskSummaryView, "nextRun" | "nextRunZone">,
	zone: string,
): string | undefined =>
	task.nextRun === undefined ? undefined : standingWords(task, zone);
