import { TaskLedgerError, type TaskSummary } from "./ledger.ts";
import type { TaskChange } from "./ledger-port.ts";

type Status = TaskSummary["status"];
interface Rule {
	from: Status;
	event: TaskChange["kind"];
	to: Status;
	allow: "manager" | "assigned";
}

export const transitions: readonly Rule[] = [
	{ from: "open", event: "edit", to: "open", allow: "manager" },
	{ from: "open", event: "assign", to: "open", allow: "manager" },
	{ from: "open", event: "progress", to: "open", allow: "assigned" },
	{ from: "open", event: "newSession", to: "open", allow: "manager" },
	{ from: "open", event: "complete", to: "completed", allow: "manager" },
	{ from: "open", event: "archive", to: "archived", allow: "manager" },
	{ from: "completed", event: "archive", to: "archived", allow: "manager" },
	{ from: "completed", event: "reopen", to: "open", allow: "manager" },
	{ from: "archived", event: "reopen", to: "open", allow: "manager" },
];

/** The caller has already locked a task the actor may read. */
export function transition(
	from: Status,
	event: TaskChange["kind"],
	manager: boolean,
): Status {
	const rule = transitions.find((r) => r.from === from && r.event === event);
	if (!manager && rule?.allow !== "assigned")
		throw new TaskLedgerError("denied");
	if (!rule) throw new TaskLedgerError("transition");
	return rule.to;
}
