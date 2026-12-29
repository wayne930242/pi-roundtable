import type { StandingView, TaskSummaryView } from "../src/api-types.ts";
import {
	aTask,
	type Board,
	filed,
	schedule,
	started,
	talk,
} from "./task-column-fixture.ts";

const pausedSchedule = { ...schedule, id: 9, nextRun: null, paused: true };
const weekly = (id: number) => ({ ...schedule, id, title: `Report ${id}` });

export const board = (): Board => ({
	tasks: [
		started("Outline", 1),
		aTask("Daily brief", 2, {
			standing: true,
			nextRun: "2026-12-31T07:30:00Z",
			version: 4,
		}),
		started("Done notes", 1, { status: "completed", version: 3 }),
		started("Old notes", 3, { status: "archived", version: 7 }),
	],
	sources: [
		talk("quill", "Quill", 1),
		talk("keeper", "Keeper", 2, {
			schedules: [weekly(1), weekly(2), weekly(3)],
		}),
		talk("quill", "Quill", 9, {
			current: false,
			readOnly: true,
			preview: "An earlier word",
		}),
	],
	receivers: [
		{
			room: "app:agent.pilot",
			generation: "d".repeat(64),
			kind: "agent",
			name: "pilot",
			displayName: "Pilot",
			helper: false,
			readOnly: true,
			schedules: [pausedSchedule],
		},
	],
	archive: [filed("gone", "Gone knight", 5)],
});

export interface Call {
	method: string;
	path: string;
	body: unknown;
}

const slot = (number: number) => ({
	slot: number,
	recurrence: {
		kind: "weekly" as const,
		time: "09:00",
		weekdays: ["mon" as const],
	},
	timeZone: "UTC",
	paused: false,
	nextRun: "2026-12-31T09:00:00Z",
});
export const standingView: StandingView = {
	settings: {
		id: "confirmation",
		taskId: "Daily brief",
		version: 2,
		taskVersion: 3,
		assignmentVersion: 1,
		source: null,
		document: "Say what is new.",
		assignee: "scribe",
		timeZone: "UTC",
		schedules: [slot(0).recurrence, slot(1).recurrence],
	},
	schedules: [slot(0), slot(1)],
	nextRun: "2026-12-31T09:00:00Z",
};

/** The host does what it is told, so the next read shows it. */
export function write(
	data: Board,
	call: Call,
	query: URLSearchParams,
): unknown {
	const { method, path } = call;
	const body = call.body as {
		paused?: boolean;
		change?: { kind: string; title?: string };
	};
	const route = path.split("?")[0] ?? "";
	if (route.endsWith("/start-over")) {
		const room = decodeURIComponent(route.split("/")[2] ?? "");
		data.sources = data.sources?.map((one) =>
			one.room === room && one.current
				? { ...one, current: false, readOnly: true, schedules: [] }
				: one,
		);
		return { ok: true };
	}
	const scheduled = /^api\/schedules\/(\d+)$/.exec(route);
	if (scheduled) {
		const id = Number(scheduled[1]);
		data.sources = data.sources?.map((one) => ({
			...one,
			schedules:
				method === "DELETE"
					? one.schedules.filter((each) => each.id !== id)
					: one.schedules.map((each) =>
							each.id === id ? { ...each, paused: !!body.paused } : each,
						),
		}));
		return { ok: true };
	}
	if (method === "DELETE" && route.startsWith("api/tasks/sources/")) {
		const kept = (one: { segment: number }) =>
			one.segment !== Number(query.get("segment"));
		data.sources = data.sources?.filter(kept);
		data.archive = data.archive?.filter(kept);
		return { ok: true };
	}
	if (route.includes("/standing/schedules/")) {
		const parts = route.split("/");
		return { slot: Number(parts.at(-2)), action: parts.at(-1) };
	}
	const task = /^api\/tasks\/([^/]+)$/.exec(route);
	if (!task) return { ok: true };
	const id = decodeURIComponent(task[1] ?? "");
	const found = data.tasks?.find((one) => one.id === id);
	if (!found) return Response.json({}, { status: 404 });
	if (method === "DELETE") {
		data.tasks = data.tasks?.filter((one) => one !== found);
		return { ok: true };
	}
	const status: Record<string, TaskSummaryView["status"]> = {
		complete: "completed",
		archive: "archived",
		reopen: "open",
	};
	const next: TaskSummaryView = {
		...found,
		status: status[body.change?.kind ?? ""] ?? found.status,
		title: body.change?.title ?? found.title,
		version: found.version + 1,
	};
	data.tasks = data.tasks?.map((one) => (one === found ? next : one));
	return { ...next, history: [] };
}
