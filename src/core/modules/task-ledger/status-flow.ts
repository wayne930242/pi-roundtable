import { TaskLedgerError } from "./ledger.ts";
import type { TaskFailure } from "./ledger-history.ts";
import type { TaskRunLease, TaskStatusCard } from "./ledger-status.ts";

type Phase = "absent" | "open" | "done" | "archived" | "reassigned";
type Status = TaskStatusCard["status"];
export type TaskEvent = "complete" | "archive" | "assign" | "reopen";
type RunEvent = {
	[K in keyof TaskRunLease]: {
		kind: K;
		status: Parameters<TaskRunLease[K]>[1];
		sequence: number;
		lease: string;
		failure?: TaskFailure | undefined;
	};
}[keyof TaskRunLease];
export type CardEvent =
	| { kind: TaskEvent | "availability" }
	| { kind: "start" | "exit"; lease: string }
	| { kind: "approvals"; status: "idle" | "waiting" }
	| RunEvent;

interface Rule {
	from: Phase;
	event: CardEvent["kind"];
	to: Status;
	replace?: readonly Status[];
}

export const activeStatuses = ["running", "using-tool", "writing"] as const;

// Open includes both active and settled turns. Only a matching lease may report activity.
export const statusFlow = [
	{ from: "absent", event: "start", to: "running" },
	{ from: "open", event: "start", to: "running" },
	{ from: "open", event: "update", to: "running" },
	{ from: "open", event: "update", to: "using-tool" },
	{ from: "open", event: "update", to: "writing" },
	{ from: "open", event: "update", to: "waiting" },
	{ from: "open", event: "update", to: "blocked" },
	{ from: "open", event: "finish", to: "idle" },
	{ from: "open", event: "finish", to: "stopped" },
	{ from: "open", event: "finish", to: "waiting" },
	{ from: "open", event: "finish", to: "blocked" },
	{ from: "open", event: "approvals", to: "idle" },
	{ from: "open", event: "approvals", to: "waiting" },
	{ from: "open", event: "exit", replace: activeStatuses, to: "stopped" },
	{
		from: "open",
		event: "availability",
		replace: activeStatuses,
		to: "stopped",
	},
	{ from: "open", event: "complete", to: "done" },
	{ from: "open", event: "archive", to: "archived" },
	{ from: "open", event: "assign", to: "reassigned" },
	{ from: "done", event: "archive", to: "archived" },
	{ from: "done", event: "reopen", to: "idle" },
	{ from: "archived", event: "reopen", to: "idle" },
] as const satisfies readonly Rule[];

export function phase(status?: Status): Phase {
	if (!status) return "absent";
	return status === "done" || status === "archived" || status === "reassigned"
		? status
		: "open";
}

export interface CardState {
	status: Status;
	lease: string | null;
	last_sequence: string;
}

/** A duplicate advances only the lease cursor. A stale report cannot even do that. */
export function advance(previous: CardState | undefined, event: CardEvent) {
	const from = phase(previous?.status);
	const rule = statusFlow.find(
		(r) =>
			r.from === from &&
			r.event === event.kind &&
			(!("status" in event) || r.to === event.status),
	);
	if ("sequence" in event) {
		if (!Number.isSafeInteger(event.sequence) || event.sequence < 1 || !rule)
			throw new TaskLedgerError("invalid");
		if (
			previous?.lease !== event.lease ||
			event.sequence <= Number(previous.last_sequence)
		)
			return undefined;
	}
	if (event.kind === "availability") {
		if (!previous || rule?.event !== "availability")
			throw new TaskLedgerError("conflict");
		// An older archive may have cleared the lease without stopping the activity.
		const active = rule.replace.some((s) => s === previous.status);
		return {
			status: active ? rule.to : previous.status,
			changed: true,
			move: false,
			lease: null,
			sequence: 0,
		};
	}
	if (!rule) throw new TaskLedgerError("transition");
	if (
		event.kind === "exit" &&
		(previous?.lease !== event.lease ||
			rule.event !== "exit" ||
			!rule.replace.some((s) => s === previous.status))
	)
		return undefined;
	if (
		event.kind === "approvals" &&
		(previous?.lease !== null ||
			(previous.status !== "idle" && previous.status !== "waiting"))
	)
		return;
	const status = rule.to;
	const changed = status !== previous?.status;
	return {
		status,
		changed,
		move:
			!previous ||
			(changed &&
				(status === "waiting" || status === "blocked" || status === "done")),
		lease:
			event.kind === "start" || event.kind === "update" ? event.lease : null,
		sequence: "sequence" in event ? event.sequence : 0,
	};
}
