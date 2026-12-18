import type { TaskDetailView } from "../src/api-types.ts";

export const at = "2026-10-12T01:00:00Z";
export const session = (conversationId: string) => ({
	conversationId,
	taskId: "entry",
	agent: "scribe",
	assignmentVersion: 1,
	createdAt: at,
});
export const old = session("old");
export const latest = session("latest");
export const next = session("next");
export const base: TaskDetailView = {
	id: "entry",
	version: 4,
	assignee: "scribe",
	assignmentVersion: 1,
	createdAt: at,
	updatedAt: at,
	title: "Numbers",
	description: "Private handoff",
	progress: "",
	handoff: "",
	work: { initial: { ...old, version: 1, document: "Private handoff" } },
	status: "open",
	history: [],
	sessions: [session("unused"), old, latest],
};
export const root = "api/tasks/entry/campaign-history";
export const report = {
	...old,
	closedAt: at,
	result: "Seven checked",
	evidence: "Appendix 3",
	unfinished: ["English copy"],
};
export const row = (link: typeof old, number: number) => ({
	...link,
	number,
	startedAt: at,
	title: "Numbers",
	closed: link === old,
	preview: link === old ? report.result : "Fresh numbers",
});
export const first = {
	campaigns: [row(latest, 2)],
	total: 2,
	matches: 2,
	more: true,
	cursor: "next & page",
};
export const last = {
	campaigns: [row(old, 1)],
	total: 2,
	matches: 2,
	more: false,
};
export const closedLatest = {
	...row(latest, 2),
	total: 2,
	closed: true,
	closing: { ...report, ...latest },
};
export const running = (requestId: string) => ({
	...old,
	status: "running",
	requestId,
	revision: 4,
	placement: 10,
	placedAt: at,
	updatedAt: at,
	title: "Numbers",
	readOnly: false,
});
