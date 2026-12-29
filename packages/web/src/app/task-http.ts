import type { TaskLedgerError, TaskSummary } from "pi-roundtable";
import type { TaskSessionView, TaskUpdateInput } from "../api-types.ts";
import { bad, HttpError } from "./api-http.ts";

/** Only pass reads: a gate change can repeat the lookup before returning its result. */
export interface TaskGuard {
	recheck(): Promise<void>;
	recheck<T>(read: () => Promise<T>): Promise<T>;
	veto(): boolean;
}

export const missing = () => new HttpError(404, "There is no such API.");
export const invalid = () => bad("Invalid task request.");
export const conflict = () =>
	new HttpError(409, "This task has changed. Reload it and try again.");

/** The ledger's refusal as the route answers it. */
export function refusal({ code }: TaskLedgerError): HttpError {
	switch (code) {
		case "denied":
		case "not-found":
			return missing();
		case "invalid":
			return invalid();
		case "conflict":
			return conflict();
		case "transition":
			return new HttpError(
				409,
				"The current task status does not allow this change.",
			);
	}
}

/** When a standing task goes out next, null where no schedule is due, and in which time zone it is kept. */
export const nextRunOf = ({
	standing,
	nextRun,
	nextRunZone,
}: Pick<TaskSummary, "standing" | "nextRun" | "nextRunZone">) =>
	standing && {
		nextRun: nextRun?.toISOString() ?? null,
		...(nextRun && nextRunZone && { nextRunZone }),
	};

export function only(body: object, ...fields: string[]) {
	if (Object.keys(body).some((key) => !fields.includes(key))) throw invalid();
}

export function taskUuid(value: unknown): string {
	if (
		typeof value !== "string" ||
		!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
			value,
		)
	)
		throw invalid();
	return value;
}

export function revision(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
		throw invalid();
	return value;
}

function changeOf(input: unknown): TaskUpdateInput["change"] {
	if (typeof input !== "object" || input === null || Array.isArray(input))
		throw invalid();
	const { kind, title, description, agent, handoff, text } = input as Record<
		string,
		unknown
	>;
	switch (kind) {
		case "edit":
			only(input, "kind", "title", "description");
			if (typeof title !== "string" || typeof description !== "string")
				throw invalid();
			return { kind, title, description };
		case "assign":
			only(input, "kind", "agent", "handoff");
			if (agent !== null && typeof agent !== "string") throw invalid();
			if (handoff !== undefined && typeof handoff !== "string") throw invalid();
			return { kind, agent, handoff: handoff ?? "" };
		case "progress":
			only(input, "kind", "text");
			if (typeof text !== "string") throw invalid();
			return { kind, text };
		case "complete":
		case "archive":
		case "reopen":
			only(input, "kind");
			return { kind };
		default:
			throw invalid();
	}
}

export function taskUpdate(body: Record<string, unknown>): TaskUpdateInput {
	only(body, "version", "change");
	return { version: revision(body.version), change: changeOf(body.change) };
}

export function sessionView({
	conversationId,
	taskId,
	agent,
	createdAt,
	assignmentVersion,
	preview,
}: TaskSummary["sessions"][number]): TaskSessionView {
	return {
		conversationId,
		taskId,
		agent,
		createdAt: createdAt.toISOString(),
		assignmentVersion,
		...(preview && { preview: { ...preview, at: preview.at.toISOString() } }),
	};
}
