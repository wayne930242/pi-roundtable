import type { TaskLedgerView } from "pi-roundtable";
import { TaskLedgerError } from "pi-roundtable";
import type { TaskCheckConfirmInput } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { bodyOf } from "./api-http.ts";
import { ownerTask } from "./owner-task.ts";
import { invalid, missing, only, revision, taskUuid } from "./task-http.ts";
import type { PageAccess } from "./task-pages.ts";
import { detail } from "./task-views.ts";

/** Checks of standing requests go on also where new tasks are not looked over. */
export const supportsChecks = (book: TaskLedgerView) =>
	!!(book.ownerCheck && book.workScope);

function confirmation(body: Record<string, unknown>): TaskCheckConfirmInput {
	only(body, "version", "taskVersion", "title", "document", "assignee");
	const { title, document, assignee } = body;
	if (
		typeof title !== "string" ||
		typeof document !== "string" ||
		!document.trim() ||
		(assignee !== null && (typeof assignee !== "string" || !assignee.trim()))
	)
		throw invalid();
	return {
		version: revision(body.version),
		taskVersion: revision(body.taskVersion),
		title,
		document,
		assignee,
	};
}

/** POST tasks/:taskId/check/:id/confirm, /cancel or /retry. None of them starts a knight. */
export async function checkRoutes(
	request: Request,
	admission: Authenticated,
	access: PageAccess,
	origin: string,
	taskId: string,
	[key, action, ...rest]: readonly string[],
) {
	const { guard, deliver, drafts } = ownerTask(
		request,
		admission,
		access,
		origin,
		taskId,
	);
	if (request.method !== "POST" || rest.length) throw missing();
	if (new URL(request.url).searchParams.size) throw invalid();
	const id = taskUuid(key);
	const body = await bodyOf(request);
	const input = action === "confirm" ? confirmation(body) : undefined;
	if (!input) {
		if (action !== "cancel" && action !== "retry") throw missing();
		only(body, "version");
	}
	const version = revision(body.version);
	try {
		return await deliver(async () => {
			const checks = access.book.ownerCheck?.(guard);
			if (!checks) throw missing();
			const task = input
				? await checks.confirm({ id, ...input })
				: await checks[action === "retry" ? "retry" : "cancel"]({
						id,
						version,
					});
			return detail(task, task.work && (await drafts.readTask(task, access)));
		});
	} catch (error) {
		// Only after deliver has rechecked owner access on the failed write.
		if (
			error instanceof TaskLedgerError &&
			error.code === "invalid" &&
			"reason" in error &&
			error.reason === "suggested-knight-replaced"
		)
			return json({ error: invalid().message, reason: error.reason }, 400);
		throw error;
	}
}
