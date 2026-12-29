// What a row of the task column offers on a long press, a right click, the Menu key or its ⋯ button.
// The menu is built from the row itself, so it also works for a room the page's list does not hold.

import type {
	StandingView,
	TaskSummaryView,
	WorkSchedule,
} from "../../src/api-types.ts";
import type { MenuItem } from "./action-menu.ts";
import { openAgentSheet } from "./agent-sheet.ts";
import { store } from "./app-store.ts";
import { bulkApi } from "./bulk-api.ts";
import { unreadIn } from "./bulk-items.ts";
import type { ColumnRow } from "./column-rows.ts";
import "./layout-icons.ts";
import {
	changeTask,
	type MenuHost,
	pauseSchedules,
	pauseStanding,
	readStanding,
	reason,
	type Segment,
} from "./menu-acts.ts";
import type { MenuSpec } from "./menu-items.ts";
import { translate as t } from "./messages.ts";
import { setRoomMuted } from "./mute.ts";
import { openTeamSheet } from "./team-sheet.ts";
import { toast } from "./toast.ts";

/** What a menu item asks to have drawn over the column: a question, a list or a form. */
export type ColumnAsk =
	| { kind: "archive-talk"; room: string; name: string }
	| {
			kind: "end-room";
			name: string;
			schedules: readonly WorkSchedule[];
			/** Where the conversation goes, or none where there is none yet. */
			stays: "recent" | "past" | undefined;
	  }
	| {
			kind: "end-task";
			task: TaskSummaryView;
			name: string;
			view: StandingView;
	  }
	| { kind: "schedules"; room: string }
	| { kind: "timings"; task: TaskSummaryView }
	| {
			kind: "form";
			mode: "edit" | "progress" | "assign";
			task: TaskSummaryView;
	  }
	| { kind: "delete-task"; key: string; task: TaskSummaryView; name: string }
	| {
			kind: "delete-segment";
			key: string;
			segment: Segment;
			name: string;
			at: string;
			preview: string;
	  };

export interface ColumnMenuContext {
	/** What the host says it can do. */
	purge: boolean;
	standing: boolean;
	/** The schedules pane is served, so schedules can be changed. */
	schedules: boolean;
	/** How many messages of the row are unread. */
	unread: number;
	host: MenuHost;
	ask(ask: ColumnAsk): void;
}

/** How long a conversation without a schedule stays among the recent ones. */
const RECENT_MS = 30 * 86_400_000;

function taskMenu(
	row: Extract<ColumnRow, { kind: "task" }>,
	context: ColumnMenuContext,
): MenuItem[] {
	const { summary: task, view, key } = row;
	const { ask, host } = context;
	const name = view.title;
	const change = (kind: "complete" | "archive" | "reopen") => () => {
		void changeTask(host, task, { kind });
	};
	const archive: MenuItem = {
		id: "archive",
		label: t("Archive"),
		icon: "archive",
		run: change("archive"),
	};
	if (task.status !== "open") {
		const items: MenuItem[] = [
			{
				id: "reopen",
				label: t("Reopen"),
				icon: "refresh",
				run: change("reopen"),
			},
		];
		if (task.status === "completed") items.push(archive);
		else if (context.purge)
			items.push({
				id: "delete",
				label: t("Delete for good"),
				icon: "trash",
				tone: "danger",
				run: () => ask({ kind: "delete-task", key, task, name }),
			});
		return items;
	}
	const form = (mode: "edit" | "progress" | "assign") => () =>
		ask({ kind: "form", mode, task });
	const standing = !!task.standing && context.standing;
	const items: MenuItem[] = [];
	if (standing) {
		items.push({
			id: "schedules",
			label: t("Manage schedules"),
			icon: "schedules",
			run: () => ask({ kind: "timings", task }),
		});
		// No next run means no timing is left to pause.
		if (task.nextRun !== null)
			items.push({
				id: "pause",
				label: t("Pause all"),
				icon: "stop",
				run: () => {
					void pauseStanding(host, task);
				},
			});
	}
	items.push(
		{ id: "edit", label: t("Edit task"), icon: "edit", run: form("edit") },
		{
			id: "progress",
			label: t("Update progress"),
			icon: "notes",
			run: form("progress"),
		},
	);
	if (!task.work || task.work.initial)
		items.push({
			id: "assign",
			label: task.assignee ? t("Reassign") : t("Assign knight"),
			icon: "profile",
			run: form("assign"),
		});
	items.push({
		id: "complete",
		label: t("Complete"),
		icon: "check",
		run: change("complete"),
	});
	if (standing)
		items.push({
			id: "end",
			label: t("End standing"),
			icon: "close",
			tone: "danger",
			// The question names how many timings go, so they are read first.
			run: async () => {
				try {
					const view = await readStanding(host, task.id);
					ask({ kind: "end-task", task, name, view });
				} catch (failure) {
					toast(reason(failure), "danger");
					host.refresh();
				}
			},
		});
	items.push(archive);
	return items;
}

async function readOne(context: ColumnMenuContext, room: string) {
	// The list's own rooms clear at once, with an undo; another is marked at the host.
	if (Object.keys(unreadIn([room])).length > 0) {
		const actions = await import("./bulk-actions.ts");
		await actions.markAllRead([room]);
	} else
		await bulkApi
			.readAll([room])
			.catch((failure: Error) => toast(failure.message, "danger"));
	context.host.refresh();
}

function roomMenu(
	row: Exclude<ColumnRow, { kind: "task" }>,
	context: ColumnMenuContext,
): MenuItem[] {
	const { key } = row;
	const { ask, host } = context;
	const name = row.entry.displayName || row.entry.name;
	const { room } = row.entry;
	const state = store.getState();
	const view = state.rooms[room]?.view;
	// The coordinator is the team's entry: nothing of it is deleted here.
	const coordinator = view?.coordinator === true;
	if (row.kind === "archive" || (row.kind === "room" && !row.entry.current)) {
		if (!context.purge || coordinator) return [];
		const { kind } = row;
		const { generation, segment, preview, at } = row.entry;
		return [
			{
				id: "delete",
				label: t("Delete for good"),
				icon: "trash",
				tone: "danger",
				run: () =>
					ask({
						kind: "delete-segment",
						key,
						segment: { kind, room, generation, segment },
						name,
						at,
						preview,
					}),
			},
		];
	}
	const { entry } = row;
	// A receiver awaits its first message; it has no conversation to read or archive.
	const talk = row.kind === "room" ? row.entry : undefined;
	const writable =
		!!talk &&
		!talk.readOnly &&
		!talk.closed &&
		!talk.dismissed &&
		talk.kind !== "thread";
	const scheduled =
		context.schedules && entry.schedules.length > 0 ? entry.schedules : [];
	const hidden = !!talk?.hidden || state.hidden.includes(room);
	const entryRoom = !!(view?.fixedEntry || view?.home || coordinator);
	const placement: MenuItem[] =
		talk &&
		writable &&
		!talk.helper &&
		!entryRoom &&
		(hidden || !scheduled.length)
			? [
					{
						id: "hide",
						label: hidden ? t("Unhide") : t("Hide"),
						icon: hidden ? "eye" : "eye-off",
						run: async () => {
							const layout = await import("./layout-actions.ts");
							await layout.hideRoom(room, !hidden);
							host.refresh();
						},
					},
				]
			: [];
	const edit: MenuItem[] =
		entry.kind === "thread"
			? []
			: [
					{
						id: "edit",
						label: entry.kind === "group" ? t("Edit group") : t("Edit knight"),
						icon: "profile",
						run: () =>
							entry.kind === "group"
								? openTeamSheet({ kind: "group", name: entry.name })
								: openAgentSheet(entry.name),
					},
				];
	const archive: MenuItem[] = writable
		? [
				{
					id: "archive-talk",
					label: t("Archive this conversation"),
					icon: "archive",
					run: () => ask({ kind: "archive-talk", room, name }),
				},
			]
		: [];
	if (scheduled.length) {
		const running = scheduled.some((one) => !one.paused);
		return [
			{
				id: "schedules",
				label: t("Manage schedules"),
				icon: "schedules",
				run: () => ask({ kind: "schedules", room }),
			},
			{
				id: "pause",
				label: running ? t("Pause all") : t("Resume all"),
				icon: running ? "stop" : "refresh",
				run: () => pauseSchedules(host, scheduled, running),
			},
			...edit,
			...archive,
			...placement,
			{
				id: "end",
				label: t("End standing"),
				icon: "close",
				tone: "danger",
				run: () =>
					ask({
						kind: "end-room",
						name,
						schedules: scheduled,
						stays: !talk
							? undefined
							: !hidden && Date.parse(talk.at) >= Date.now() - RECENT_MS
								? "recent"
								: "past",
					}),
			},
		];
	}
	const items: MenuItem[] = [];
	if (talk && context.unread > 0)
		items.push({
			id: "read",
			label: t("Mark as read"),
			icon: "check",
			run: () => readOne(context, room),
		});
	items.push(...archive, ...placement, ...edit);
	// Whether it pushes is known of a room the page's list holds, and a temp knight's room pushes through its knight.
	if (view && state.order.includes(room) && writable && !talk?.helper)
		items.push({
			id: "notifications",
			label: t("Notifications"),
			icon: view.muted ? "bell-off" : "bell",
			checked: !view.muted,
			run: async () => {
				const muted = view.muted !== true;
				if (!(await setRoomMuted(room, muted))) return;
				toast(
					muted
						? t("Notifications are off for {name}", { name })
						: t("Notifications are on for {name}", { name }),
				);
			},
		});
	return items;
}

/** The menu of a row, or none when there is nothing to offer. */
export function columnMenu(
	row: ColumnRow,
	context: ColumnMenuContext,
): MenuSpec | undefined {
	const items =
		row.kind === "task" ? taskMenu(row, context) : roomMenu(row, context);
	if (!items.length) return;
	const title =
		row.kind === "task"
			? row.view.title
			: row.entry.displayName || row.entry.name;
	return { title, items };
}
