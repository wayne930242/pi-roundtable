import type {
	TaskDetailView,
	TaskEventView,
	TaskHistoryView,
	TaskRuleView,
	TaskSessionReceipt,
	TaskStatusCardView,
	TaskSummaryView,
	TasksView,
} from "../../src/api-types.ts";
import { listPreview } from "../../src/list-preview.ts";
import { stamp, when } from "./format.ts";
import { translate as t } from "./messages.ts";
import { matchesTarget, targetKey, targetOf } from "./task-view.ts";
import { turnState } from "./task-words.ts";
import type {
	TaskConversation,
	TaskHistory,
	TaskMessage,
	TaskTarget,
	WorkspaceTask,
} from "./task-workspace.ts";

export const taskPath = (id: string) => `tasks/${encodeURIComponent(id)}`;
export const chatPath = (target: TaskTarget) =>
	`${taskPath(target.taskId)}/sessions/${encodeURIComponent(target.conversationId)}`;
export const currentAssignment = (
	task: TaskSummaryView,
	link: TaskTarget & { agent: string },
) =>
	link.taskId === task.id &&
	link.assignmentVersion === task.assignmentVersion &&
	link.agent === task.assignee;
export const sameLink = (
	a: TaskTarget & { agent: string },
	b: TaskTarget & { agent: string },
) => matchesTarget(a, b) && a.agent === b.agent;

export interface Listing<P> {
	value: P;
	revocations: ReadonlyMap<string, symbol> | undefined;
}

// mergeBook preserves newer versions and equal-count previews. Neither may
// cross a denial, even if the task subsequently appears in another listing.
export function visibleTasks(
	held: Listing<TasksView> | undefined,
	now: Listing<TasksView>["revocations"],
) {
	if (!held || held.revocations === now) return held?.value;
	return {
		...held.value,
		tasks: held.value.tasks.filter(({ id }) => {
			const key = `task:${id}`;
			return held.revocations?.get(key) === now?.get(key);
		}),
	};
}

/** The list carries previews; detail and write receipts don't. Neither may roll back a newer revision. */
function preserve(
	held: TaskSummaryView | undefined,
	next: TaskSummaryView,
): TaskSummaryView {
	if (held && held.version > next.version) return held;
	const old = new Map(held?.sessions.map((s) => [s.conversationId, s]));
	return {
		...next,
		// Filter before routing. A malformed exact link must not look like an unstarted task.
		sessions: next.sessions
			.filter(
				(s) =>
					s.taskId === next.id &&
					(s.assignmentVersion < next.assignmentVersion ||
						currentAssignment(next, s)),
			)
			.map((s) => {
				const prior = old.get(s.conversationId);
				return prior &&
					sameLink(s, prior) &&
					(prior.preview?.count ?? 0) >= (s.preview?.count ?? 0)
					? prior
					: s;
			}),
	};
}
export function mergeBook(
	held: TasksView | undefined,
	incoming: TasksView,
): TasksView {
	const prior = new Map(held?.tasks.map((task) => [task.id, task]));
	return {
		...incoming,
		tasks: incoming.tasks.map((task) => preserve(prior.get(task.id), task)),
	};
}
export function replaceTask(
	held: TasksView | undefined,
	next: TaskSummaryView,
) {
	if (!held) return;
	const prior = held.tasks.find((item) => item.id === next.id);
	if (prior && prior.version >= next.version) {
		// A check moves on without a new revision of its task, and only a read of the task has its findings.
		const { check } = next;
		return check &&
			prior.version === next.version &&
			prior.check?.id === check.id &&
			prior.check.version <= check.version
			? {
					...held,
					tasks: held.tasks.map((item) =>
						item === prior ? { ...prior, check } : item,
					),
				}
			: held;
	}
	return {
		...held,
		tasks: [
			preserve(prior, next),
			...held.tasks.filter((item) => item.id !== next.id),
		],
	};
}

// A session receipt advances the task without checking its source. Keep the
// last full task revision through board copies and successive receipts only.
const carriedSourceAt = Symbol("carriedSourceAt");
interface BoardTask extends TaskSummaryView {
	[carriedSourceAt]?: number;
}
export const sourceVersion = (task: BoardTask) =>
	task[carriedSourceAt] ?? task.version;

export function prepared(
	task: TaskSummaryView,
	receipt: TaskSessionReceipt,
): BoardTask | undefined {
	const { session, version } = receipt;
	if (
		!currentAssignment(task, session) ||
		!session.conversationId ||
		version !== task.version + 1 ||
		task.sessions.some((s) => s.conversationId === session.conversationId)
	)
		return;
	return {
		...task,
		version,
		[carriedSourceAt]: sourceVersion(task),
		sessions: [...task.sessions, session],
	};
}

/** The page without the steady shell knows no failed turn apart from one that asked something. */
function state(
	status: TaskStatusCardView["status"] | undefined,
	steady: boolean,
): TaskConversation["state"] {
	const now = turnState(status);
	return now === "failed" && !steady ? "waiting" : now;
}

/** Who a task that has not started is for. The steady shell calls them what every other place does. */
export const assigned = (name: string, knight: boolean) =>
	knight ? t("Knight: {name}", { name }) : t("Rule: {name}", { name });

function eventText(
	{ change }: TaskEventView,
	rules: Map<string, TaskRuleView>,
	knights: boolean,
) {
	const rule = (agent: string | null) =>
		agent
			? assigned(rules.get(agent)?.displayName || agent, knights)
			: t("Unassigned");
	switch (change.kind) {
		case "create":
		case "edit":
			return [
				change.kind === "create" ? t("New task") : t("Edit task"),
				change.title,
				change.description,
				change.kind === "create" && rule(change.assignee),
			]
				.filter(Boolean)
				.join(" · ");
		case "assign":
			return [rule(change.agent), change.handoff].filter(Boolean).join(" · ");
		case "progress":
			return `${t("Progress")} · ${change.text}`;
		case "complete":
			return t("Completed");
		case "archive":
			return t("Archived");
		case "reopen":
			return t("Reopened");
		case "newSession":
			return t("New conversation");
	}
}

export function taskDirectory(book: Pick<TasksView, "directory" | "rules">) {
	return book.directory ?? book.rules;
}

export function fixedAssignee(
	book: Pick<TasksView, "directory" | "rules">,
	name: string | null | undefined,
) {
	return (
		!!book.directory?.some((r) => r.name === name) &&
		!book.rules.some((r) => r.name === name)
	);
}

export function conversationPreview(text: string, name?: string) {
	// The excerpt alone cannot distinguish a delivery from a copied handoff.
	if (typeof name !== "string") return listPreview(text);
	const label =
		name.length <= 80 && name.isWellFormed()
			? name.replace(/[\p{Bidi_Control}\p{Cc}\s]+/gu, " ").trim()
			: "";
	return label
		? t("Webhook notification · {name}", { name: label })
		: t("Webhook notification");
}

export function workspaceTasks(
	book: TasksView,
	cards: readonly TaskStatusCardView[],
	detail: TaskDetailView | undefined,
	timeZone: string,
	running: ReadonlySet<string>,
	history?: TaskHistory,
	/** For the steady shell: its events say "knight", not "rule", and a failed turn is told from a question. */
	steady = false,
): WorkspaceTask[] {
	const byName = new Map(taskDirectory(book).map((rule) => [rule.name, rule]));
	const byId = new Map(cards.map((card) => [card.conversationId, card]));
	const agent = (name: string) => ({
		name: byName.get(name)?.displayName || name,
		spec: byName.get(name)?.character,
	});
	return book.tasks.map((task) => {
		const conversations = task.sessions
			.map((session, index): TaskConversation => {
				const lookup = byId.get(session.conversationId);
				const card =
					lookup &&
					matchesTarget(session, lookup) &&
					lookup.agent === session.agent
						? lookup
						: undefined;
				const activity = running.has(targetKey(session))
					? "working"
					: state(card?.status, steady);
				const { preview } = session;
				const count = Math.max(
					preview?.count ?? 0,
					history && matchesTarget(session, history) && "messages" in history
						? history.messages.length
						: 0,
				);
				return {
					...targetOf(session),
					agent: agent(session.agent),
					title: t("Conversation {number}", { number: index + 1 }),
					state: activity,
					invoked: !!(
						count ||
						card ||
						activity === "working" ||
						task.work?.initial?.conversationId === session.conversationId
					),
					readOnly:
						!byName.has(session.agent) ||
						card?.status === "reassigned" ||
						(task.status === "open" && card?.readOnly === true),
					updated: when(preview?.at ?? session.createdAt, timeZone),
					preview: conversationPreview(
						preview?.text ?? "",
						preview?.webhookName,
					),
					messageCount: count,
					fileName: preview?.fileName,
				};
			})
			.reverse();
		return {
			id: task.id,
			version: task.version,
			assignmentVersion: task.assignmentVersion,
			title: task.title,
			status: task.status,
			standing: task.standing,
			standingPending:
				book.standing &&
				task.standingPending &&
				!task.standing &&
				task.status === "open",
			check: task.check,
			description: task.description,
			handoff: task.handoff,
			progress: task.progress,
			source: task.work?.source,
			work: task.work,
			updated: stamp(task.updatedAt, timeZone),
			assignee: task.assignee ? agent(task.assignee) : null,
			fixedAssignee: fixedAssignee(book, task.assignee),
			conversations,
			events:
				detail?.id === task.id && detail.version === task.version
					? detail.history.map((event) => ({
							version: event.version,
							at: when(event.at, timeZone),
							by: event.agent ? agent(event.agent).name : t("You"),
							text: eventText(event, byName, steady),
						}))
					: undefined,
		};
	});
}

export function taskMessage(
	target: TaskTarget,
	message: TaskHistoryView["messages"][number],
): TaskMessage {
	return {
		id: message.id,
		turnId: message.turnId,
		text: message.text,
		at: message.at,
		from:
			message.role === "user"
				? "you"
				: message.role === "handoff"
					? "handoff"
					: "knight",
		files: message.files.map((file) => ({
			name: file.name,
			size: file.size,
			href: `api/${chatPath(target)}/files/${encodeURIComponent(file.id)}`,
		})),
	};
}
