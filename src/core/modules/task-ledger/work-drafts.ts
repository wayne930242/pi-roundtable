import type { SQL } from "bun";
import type { Speaker } from "../../identity/speakers.ts";
import type { LedgerHost } from "./access.ts";
import { text } from "./commands.ts";
import { draftOpening, type Opening } from "./draft-admission.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";

/** A locator stays with this task. No source resolver, grant or approval enters the ledger. */
export function draft(input: { source?: string } | undefined) {
	if (input === undefined) return;
	if (!input || typeof input !== "object" || Array.isArray(input))
		throw new TaskLedgerError("invalid");
	const { source } = input;
	if (source === undefined) return {};
	if (Buffer.byteLength(text(source)) > 8 * 1024 || !source.trim())
		throw new TaskLedgerError("invalid");
	return { source };
}

/** The private view can admit exactly this opening. The turn guard commits the new link,
 * snapshot and spent request together, before the first asynchronous preparation step.
 * No model result, task description or source is returned through the receipt. */
export function draftStarter(
	sql: SQL,
	host: LedgerHost,
	owner: Speaker | undefined,
	view: (opening: Opening) => TaskLedgerView,
	again = false,
): TaskLedgerView["startDraft"] {
	return starter(sql, host, owner, view, again ? "repeat" : "draft");
}

export function messageStarter(
	sql: SQL,
	host: LedgerHost,
	owner: Speaker | undefined,
	view: (opening: Opening) => TaskLedgerView,
): NonNullable<TaskLedgerView["startCampaign"]> {
	return starter(sql, host, owner, view, "message");
}

function starter(
	sql: SQL,
	host: LedgerHost,
	owner: Speaker | undefined,
	view: (opening: Opening) => TaskLedgerView,
	kind: "draft" | "repeat" | "message",
) {
	const again = kind !== "draft";
	return async (
		{
			id,
			version,
			assignmentVersion,
		}: Parameters<TaskLedgerView["startDraft"]>[0],
		{
			requestId,
			confirmStandingOnce,
			checkSession,
			recheck,
			veto,
			from,
			text: body,
		}: Parameters<TaskLedgerView["startDraft"]>[1] & {
			from?: string;
			text?: string;
		},
	): ReturnType<TaskLedgerView["startDraft"]> => {
		if (!owner) throw new TaskLedgerError("denied");
		const open = host.server.team.taskConversation;
		if (!open?.withSubmission) throw new TaskLedgerError("denied");
		if (
			!text(id) ||
			!text(requestId) ||
			!Number.isSafeInteger(version) ||
			version < 1 ||
			!Number.isSafeInteger(assignmentVersion) ||
			assignmentVersion < 1 ||
			typeof recheck !== "function" ||
			typeof veto !== "function"
		)
			throw new TaskLedgerError("invalid");
		if (again && confirmStandingOnce !== undefined)
			throw new TaskLedgerError("invalid");
		await using opening = draftOpening(sql, assignmentVersion, again);
		opening.confirmStandingOnce = confirmStandingOnce;
		opening.checkSession = checkSession;
		if (kind === "message") {
			if (
				!from ||
				!text(from).trim() ||
				!body ||
				!text(body).trim() ||
				Buffer.byteLength(body) > 1024 * 1024
			)
				throw new TaskLedgerError("invalid");
			opening.from = from;
		}
		const { conversationId } = opening;
		const manager = view(opening);
		return await open.withSubmission(
			owner,
			manager,
			{
				taskId: id,
				conversationId,
				requestId,
				version,
				resume: false,
				recheck,
				veto,
			},
			async (admitted) => {
				await recheck();
				const task = kind === "message" ? undefined : await manager.get(id);
				const initial = task?.work?.initial;
				const session =
					kind === "message"
						? await manager.resolveSession(conversationId)
						: task?.sessions.find((s) => s.conversationId === conversationId);
				if (
					!session ||
					session.taskId !== id ||
					session.conversationId !== conversationId ||
					admitted !== version + 1 ||
					(kind !== "message" &&
						(task?.version !== admitted ||
							!initial ||
							(!again &&
								(initial.conversationId !== conversationId ||
									initial.version !== version)))) ||
					session.assignmentVersion !== assignmentVersion
				)
					throw new TaskLedgerError("conflict");
				const conversation = await open(owner, manager, conversationId);
				const message =
					kind === "message"
						? body
						: again
							? opening.repeatDocument
							: initial?.document;
				if (!message) throw new TaskLedgerError("conflict");
				const run =
					kind === "message"
						? conversation.run.bind(conversation)
						: conversation.handoff.bind(conversation);
				const result = await run(
					message,
					recheck,
					(current) => {
						if (veto() !== false) throw new TaskLedgerError("denied");
						if (current !== admitted) throw new TaskLedgerError("conflict");
						return false;
					},
					requestId,
				);
				await recheck();
				if (veto() !== false) throw new TaskLedgerError("denied");
				return {
					session,
					version: admitted,
					status: result.ok
						? "answered"
						: result.stopped
							? "stopped"
							: "failed",
				};
			},
		);
	};
}
