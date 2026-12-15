import type { TaskSummary } from "pi-roundtable";
import type { TaskSessionView } from "../api-types.ts";
import { bad, HttpError } from "./api-http.ts";

export const missing = () => new HttpError(404, "There is no such API.");
export const invalid = () => bad("Invalid task request.");
export const conflict = () =>
	new HttpError(409, "This task has changed. Reload it and try again.");

export function only(body: object, ...fields: string[]) {
	if (Object.keys(body).some((key) => !fields.includes(key))) throw invalid();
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
