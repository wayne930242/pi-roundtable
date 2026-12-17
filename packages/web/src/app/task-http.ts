import type { TaskSummary } from "pi-roundtable";
import type { TaskSessionView } from "../api-types.ts";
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
