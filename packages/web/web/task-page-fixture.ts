// A host's side of one task for the tests of its page: its conversations page by page from the
// newest, its writes, the approvals that wait in it and the requests to make it a standing task.
import type {
	ConfigView,
	ManagedApprovalView,
	StandingRequestView,
	TaskHistoryView,
	TaskSessionView,
	TaskSummaryView,
} from "../src/api-types.ts";
import { config, scribe } from "./steady-fixture.tsx";
import {
	answering,
	aTask,
	type Board,
	daysAgo,
	started,
} from "./task-column-fixture.ts";

type Said = TaskHistoryView["messages"][number];

export interface TaskBoard extends Board {
	/** What was said, by conversation; one that is not here has one message of each side. */
	said?: Record<string, Said[]>;
	approvals?: ManagedApprovalView[];
	requests?: StandingRequestView[];
	/** Answers a write in the test's own way. */
	write?(path: string, body: Record<string, unknown>): unknown;
}

export const said = (
	id: string,
	role: Said["role"],
	text: string,
	over: Partial<Said> = {},
): Said => ({
	id,
	turnId: `turn:${id}`,
	role,
	text,
	at: daysAgo(1),
	files: [],
	...over,
});

/** A task with several conversations, oldest first: `chat:<id>`, `chat:<id>:2`, … */
export const several = (id: string, count: number): TaskSummaryView => {
	const task = started(id, 1);
	const [first] = task.sessions as [TaskSessionView];
	return {
		...task,
		sessions: Array.from({ length: count }, (_, at) => ({
			...first,
			conversationId: at ? `chat:${id}:${at + 1}` : `chat:${id}`,
		})),
	};
};

export const standingTask = (id: string): TaskSummaryView =>
	started(id, 1, { standing: true, nextRun: "2026-12-28T07:30:00Z" });

export const approval = (id: string): ManagedApprovalView => ({
	kind: "managed",
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	at: daysAgo(0.01),
	expiresAt: new Date(Date.now() + 600_000).toISOString(),
	phase: "open",
	presenter: "Blue pencil",
	requester: "Owner",
	message: "Send the parcel to the printer",
	origin: {
		kind: "task",
		team: "team",
		owner: "owner",
		taskId: id,
		conversationId: `chat:${id}`,
		assignmentVersion: 1,
		agent: "scribe",
		turnId: "turn",
	},
});

export const standingRequest = (id: string): StandingRequestView =>
	({
		id: `request:${id}`,
		taskId: id,
		conversationId: `chat:${id}`,
		agent: "scribe",
		reason: "The same check every week",
		suggestedSchedule: "Fridays at 16:00",
		futureWork: "Check every new draft",
		createdAt: daysAgo(1),
		status: "pending",
		version: 2,
		decidedAt: null,
		review: {
			agent: "guide",
			taskVersion: 1,
			duplicateCheck: "Nothing like it yet.",
			document: "Check each issue",
		},
	}) as StandingRequestView;

/** A host whose tasks have campaigns, to-dos and webhooks. */
export const settings: ConfigView = {
	...config,
	panes: [...config.panes, "webhooks"],
};

export function taskHost(board: TaskBoard) {
	const answer = answering(board);
	const writes: { path: string; body: Record<string, unknown> }[] = [];
	const refusal = (status: number) => Response.json({}, { status });
	const held = (path: string) =>
		board.tasks?.find((task) =>
			`${path}/`.startsWith(`api/tasks/${encodeURIComponent(task.id)}/`),
		);
	const history = (link: TaskSessionView, query: URLSearchParams) => {
		const all = board.said?.[link.conversationId] ?? [
			said(`${link.conversationId}:1`, "user", `Do ${link.taskId}`),
			said(`${link.conversationId}:2`, "assistant", `Did **${link.taskId}**`),
		];
		const limit = Number(query.get("limit") ?? 25);
		const before = query.get("before");
		if (before || query.has("latest")) {
			const end = before
				? all.findIndex(({ id }) => id === before)
				: all.length;
			const messages = all.slice(Math.max(0, end - limit), end);
			return {
				session: link,
				messages,
				...(end > limit && { earlier: messages[0]?.id }),
			};
		}
		const start = all.findIndex(({ id }) => id === query.get("after")) + 1;
		const messages = all.slice(start, start + limit);
		return {
			session: link,
			messages,
			...(start + limit < all.length && { next: messages.at(-1)?.id }),
		};
	};
	const write = (path: string, body: Record<string, unknown>) => {
		const own = board.write?.(path, body);
		if (own !== undefined) return own;
		if (path === "api/tasks") {
			const made = aTask(`made${board.tasks?.length ?? 0}`, 0, {
				title: String(body.title ?? ""),
				assignee: (body.assignee as string | null) ?? null,
			});
			board.tasks = [made, ...(board.tasks ?? [])];
			return { ...made, history: [] };
		}
		const task = held(path);
		if (!task) return refusal(404);
		const base = `api/tasks/${encodeURIComponent(task.id)}`;
		const next = { ...task, version: task.version + 1 };
		const save = (done: TaskSummaryView) => {
			board.tasks = board.tasks?.map((one) => (one === task ? done : one));
			return done;
		};
		if (path === `${base}/sessions`) {
			const session: TaskSessionView = {
				taskId: task.id,
				agent: task.assignee ?? "",
				conversationId: `chat:${task.id}:${task.sessions.length + 1}`,
				assignmentVersion: task.assignmentVersion,
				createdAt: daysAgo(0),
			};
			save({ ...next, sessions: [...task.sessions, session] });
			return { version: next.version, session };
		}
		if (path === base) {
			const { kind } = body.change as { kind: string };
			const status =
				kind === "complete"
					? "completed"
					: kind === "archive"
						? "archived"
						: "open";
			return { ...save({ ...next, status }), history: [] };
		}
		const link = task.sessions.find((one) =>
			path.startsWith(
				`${base}/sessions/${encodeURIComponent(one.conversationId)}/`,
			),
		);
		if (link)
			return { version: task.version, session: link, status: "answered" };
		return refusal(404);
	};
	return {
		writes,
		posted: (end: string) => writes.filter(({ path }) => path.endsWith(end)),
		answer: async (
			path: string,
			query: URLSearchParams,
			init?: RequestInit,
		) => {
			if (path === "api/approvals")
				return { cards: board.approvals ?? [], native: [] };
			if (init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				writes.push({ path, body });
				if (path.startsWith("api/approvals/")) {
					const [card] = board.approvals ?? [];
					board.approvals = [];
					return card && { ...card, phase: "succeeded" };
				}
				return write(path, body);
			}
			if (path === "api/tasks") {
				const page = answer(path, query) as object;
				return {
					...page,
					campaigns: true,
					todos: true,
					rules: [scribe, { name: "quill", displayName: "Quill" }],
				};
			}
			const task = held(path);
			if (task) {
				const base = `api/tasks/${encodeURIComponent(task.id)}`;
				const link = task.sessions.find(
					(one) =>
						path ===
						`${base}/sessions/${encodeURIComponent(one.conversationId)}/history`,
				);
				if (link) return history(link, query);
				if (path === `${base}/standing/requests`)
					return {
						requests: (board.requests ?? []).filter(
							(one) => one.taskId === task.id,
						),
						more: false,
					};
				if (path === `${base}/campaign-history`)
					return { campaigns: [], total: 0, matches: 0, more: false };
				if (path === `${base}/completed-todos`)
					return {
						todos: [
							{
								id: "maps",
								title: "Fold the maps",
								assignee: "scribe",
								version: 2,
								assignmentVersion: 1,
								threadId: null,
								createdAt: daysAgo(3),
								dependencies: [],
								progress: { status: "pending", summary: "" },
								result: "Folded",
								completedAt: daysAgo(2),
								completedBy: "scribe",
								sourceConversationId: "one",
								sourceNumber: 1,
								completionConversationId: null,
								completionNumber: null,
							},
						],
						total: 4,
						more: true,
						cursor: "older",
					};
				if (path === `${base}/todos`)
					return { todos: [], total: 0, more: false };
				if (path === `${base}/webhooks`) return { webhooks: [] };
				if (path === `${base}/standing`)
					return {
						settings: {
							id: "confirmed",
							taskId: task.id,
							assignee: task.assignee,
							assignmentVersion: task.assignmentVersion,
							document: "Read the sources each week",
							timeZone: "UTC",
							schedules: [],
						},
						schedules: [],
						nextRun: null,
					};
			}
			return answer(path, query);
		},
	};
}
