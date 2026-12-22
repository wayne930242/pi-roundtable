import { useLayoutEffect, useRef, useState } from "react";
import type { StandingRequestView, WorkSchedule } from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { clock, dayKey, dayLabel, today, when } from "../lib/format.ts";
import { listPreview } from "../lib/list-preview.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { listedEntries } from "../lib/primary-chat.ts";
import {
	keyForTask,
	matchesTarget,
	stateLabel,
	type TaskView,
} from "../lib/task-view.ts";
import type { WorkPages } from "../lib/work-pages.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { schedulesOf, segmentKey } from "../lib/work-segment.ts";
import { type WorkRow, workTree } from "../lib/work-tree.ts";
import { describeRecurrence, ScheduleToggle } from "../pages/schedules.tsx";
import { Icon } from "./icons.tsx";
import { SearchField } from "./search-field.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { WaitingButton } from "./waiting-button.tsx";
import { WorkEntries } from "./work-entries.tsx";
import { type LeaveIndex, WorkFooter } from "./work-menu.tsx";

export function scheduleSummary(schedules: WorkSchedule[], zone: string) {
	const next = schedules
		.map((s) => s.nextRun)
		.filter(Boolean)
		.sort()[0];
	return [
		plural(schedules.length, "{count} schedule", "{count} schedules"),
		next
			? t("next {when}", { when: when(next, zone) })
			: schedules.length && t("Paused"),
	]
		.filter(Boolean)
		.join(" · ");
}
export function ScheduleList({
	schedules,
	refresh,
}: {
	schedules: WorkSchedule[];
	refresh?: () => void;
}) {
	const { timeZone } = useConfig();
	return (
		<ul className="work-reports">
			{schedules.map((s) => (
				<li key={s.id}>
					<span>{describeRecurrence(s.recurrence)}</span>
					<strong>{s.title}</strong>
					<time dateTime={s.nextRun ?? undefined}>
						{s.nextRun
							? t("next {when}", { when: when(s.nextRun, timeZone) })
							: t("Paused")}
					</time>
					{refresh && <ScheduleToggle schedule={s} refresh={refresh} />}
				</li>
			))}
		</ul>
	);
}

function mark(text: string, query: string) {
	const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
	return at < 0 ? (
		text
	) : (
		<>
			{text.slice(0, at)}
			<mark>{text.slice(at, at + query.length)}</mark>
			{text.slice(at + query.length)}
		</>
	);
}
function pendingLabel(id: string, requests?: StandingRequestView[]) {
	if (!requests?.length || requests[0]?.taskId !== id)
		return t("Standing request pending");
	return requests.some((row) => row.review)
		? t("Standing request pending · Your decision")
		: t("Standing request pending · Awaiting review");
}
function label(
	row: WorkRow,
	query: string,
	phone: boolean,
	zone: string,
	requests?: StandingRequestView[],
) {
	if (row.kind === "task") {
		const { task, title, state, current } = row.view;
		if (row.standing && task.status === "open") {
			const { nextRun, standingSummary: summary } = row.standing;
			const next =
				nextRun === null
					? t("No next run")
					: nextRun && Number.isFinite(Date.parse(nextRun))
						? t("next {when}", {
								when: when(nextRun, summary?.timeZone ?? zone),
							})
						: t("Standing task");
			return {
				title,
				agent: task.assignee,
				state: summary
					? [
							plural(
								summary.scheduleCount,
								"{count} schedule",
								"{count} schedules",
							),
							next,
							t("To-dos: {count}", { count: summary.outstandingCount }),
						].join(" · ")
					: next,
				note: task.assignee?.name || "",
				date: task.updated,
				tone: "regular",
			};
		}
		const preview =
			current[0]?.preview || task.progress || task.description || task.handoff;
		const hit =
			query &&
			[preview, task.description, task.handoff, task.progress].find((text) =>
				text?.toLowerCase().includes(query.toLowerCase()),
			);
		return {
			title,
			agent: task.assignee,
			state: task.standingPending
				? pendingLabel(task.id, requests)
				: stateLabel(state),
			note:
				listPreview(hit || (phone && preview) || "") ||
				task.assignee?.name ||
				"",
			date: task.updated,
			tone: task.standingPending ? "waiting" : state,
		};
	}
	const { entry } = row;
	const title = entry.displayName || entry.name;
	const agent = { name: entry.name };
	if (row.kind === "receiver")
		return {
			title,
			agent,
			state: t("Scheduled work"),
			note: scheduleSummary(row.entry.schedules, zone),
			tone: "regular",
			date: "",
		};
	const live = row.kind === "room" ? row.entry : undefined;
	const schedules = live ? schedulesOf(live) : [];
	const state = !live
		? t("Archived")
		: live.dismissed
			? t("Dismissed")
			: live.kind === "thread"
				? t("Thread · read-only")
				: !live.current
					? t("Earlier conversation")
					: schedules.length
						? scheduleSummary(schedules, zone)
						: live.kind === "group"
							? t("Group")
							: live.helper
								? t("Temp knight")
								: t("Conversation");
	const date =
		dayKey(row.at, zone) === today(zone)
			? clock(row.at, zone)
			: dayLabel(row.at, Date.now(), zone);
	const note = [
		live?.folder?.name,
		live?.hidden && t("Hidden"),
		listPreview(row.entry.preview),
	]
		.filter(Boolean)
		.join(" · ");
	return { title, agent, state, note, date, tone: row.group };
}

interface Props {
	pages: WorkPages;
	leave?: LeaveIndex;
	requests?: StandingRequestView[];
	views: TaskView[];
	phone: boolean;
	mainLabel: string;
	currentRoom?: string;
	selected?: string;
	open(key: string): void;
	home(): void;
	create(): void;
	retry(): void;
}
export function WorkIndex({
	pages,
	leave = (then) => then(),
	requests,
	views,
	phone,
	mainLabel,
	currentRoom,
	selected,
	open,
	home,
	create,
	retry,
}: Props) {
	const { timeZone, app } = useConfig();
	const visit = useWorkVisit();
	const memory = visit?.memory.board;
	const quick = !!visit && !app?.legacyNavigation;
	const listed = useSelector(listedEntries);
	const entries = quick ? listed : [];
	const index = useRef<HTMLDivElement>(null);
	const [folds, setFolds] = useState(() => memory?.folds ?? new Set<string>());
	const query = pages.query.trim();
	const roots = workTree(pages, views, entries.length > 0);
	const heading = {
		active: t("In progress"),
		deferred: t("Set aside"),
		regular: t("Standing tasks"),
		past: t("Past and archived"),
	};
	const ready = useRef(false);
	// A detail can remain open while its parent listing loses access. Check
	// again when the viewer returns to that index, not on every failed read.
	const retryOnMount = useRef(pages.failed ? retry : undefined);
	useLayoutEffect(() => {
		retryOnMount.current?.();
		retryOnMount.current = undefined;
	}, []);
	useLayoutEffect(() => {
		const box = index.current;
		if (!memory || !box || ready.current || pages.busy) return;
		ready.current = true;
		box.scrollTop = memory.index;
		if (memory.search) {
			memory.search = false;
			box.querySelector("input")?.focus();
		} else if (phone && !currentRoom && memory.focus)
			box
				.querySelector<HTMLElement>('[aria-current="true"]')
				?.focus({ preventScroll: true });
	}, [memory, pages.busy, currentRoom, phone]);
	useLayoutEffect(() => {
		const box = index.current;
		return () => {
			if (memory && box && ready.current) memory.index = box.scrollTop;
		};
	}, [memory]);
	function toggle(id: string) {
		const next = new Set(folds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setFolds(next);
		if (memory) memory.folds = next;
	}
	function pick(row: WorkRow) {
		if (row.kind === "receiver") return toggle(row.key);
		if (memory) memory.focus = row.key;
		if (row.kind === "task") {
			const { task, current, previous } = row.view;
			if (row.standing) return open(row.key);
			const prior = memory?.choices.get(task.id);
			const chat =
				(prior?.assignmentVersion === task.assignmentVersion &&
					[...current, ...previous].find((chat) =>
						matchesTarget(chat, prior.target),
					)) ||
				current[0];
			if (memory && chat) memory.bindings.set(chat.conversationId, task.id);
			return open(keyForTask(chat || { taskId: task.id }));
		}
		const link = { ...row.entry, kind: row.kind };
		memory?.titles.set(row.key, row.entry.displayName);
		open(segmentKey(link, query ? row.entry.message : undefined));
	}
	function render(row: WorkRow) {
		const { key, branches, records } = row;
		const item = label(row, query, phone, timeZone, requests);
		const active = currentRoom
			? row.kind === "room" &&
				row.entry.room === currentRoom &&
				row.entry.current
			: key === (selected ?? memory?.focus);
		const expanded = folds.has(key);
		const live = row.kind === "room" ? row.entry : undefined;
		return (
			<div key={key} className="work-item">
				<div className="work-line">
					<button
						type="button"
						className="task-row"
						aria-current={active || undefined}
						aria-expanded={row.kind === "receiver" ? expanded : undefined}
						onClick={() => pick(row)}
					>
						<TaskPortrait agent={item.agent} size={phone ? 36 : 32} />
						<span className="task-label">
							<span className="task-line">
								<strong className="task-clip">{mark(item.title, query)}</strong>
								{row.pin !== undefined && <Icon name="pin" size={14} />}
								{!!live?.unread && (
									<span className="work-unread">{live.unread}</span>
								)}
								<span className="task-when">{item.date}</span>
							</span>
							<span className="task-line task-note">
								<span
									className="task-state"
									data-state={item.tone}
									data-standing={
										(row.kind === "task" && !!row.standing?.standingSummary) ||
										undefined
									}
								>
									<Icon
										size={14}
										name={
											item.tone === "regular"
												? "schedules"
												: item.tone === "completed"
													? "check"
													: row.group === "past"
														? "archive"
														: row.group === "deferred"
															? "file"
															: "rooms"
										}
									/>
									{item.state}
								</span>
								{!!item.note && (
									<span className="task-clip">· {mark(item.note, query)}</span>
								)}
							</span>
						</span>
					</button>
					{!!branches.length && (
						<button
							type="button"
							className="link-button work-fold"
							aria-expanded={expanded}
							onClick={() => toggle(key)}
						>
							{plural(branches.length, "{count} branch", "{count} branches")}{" "}
							<Icon name="chevron" size={16} />
						</button>
					)}
				</div>
				{expanded && row.kind === "receiver" && (
					<ScheduleList schedules={row.entry.schedules} />
				)}
				{expanded && !!branches.length && (
					<div className="work-children">{branches.map(render)}</div>
				)}
				{!!records.length && (
					<div className="work-children">
						<button
							type="button"
							className="link-button work-fold"
							aria-expanded={folds.has(`records:${key}`)}
							onClick={() => toggle(`records:${key}`)}
						>
							<Icon name="reset" size={16} />
							{t("Earlier records")} · {records.length}
							<Icon name="chevron" size={16} />
						</button>
						{folds.has(`records:${key}`) && records.map(render)}
					</div>
				)}
			</div>
		);
	}
	return (
		<nav
			className="task-index work-index"
			data-quick={quick || undefined}
			aria-label={t("Task board")}
		>
			<div className="work-scroll" ref={index}>
				{quick && (
					<WorkEntries
						entries={entries}
						current={currentRoom}
						leave={leave}
						home={home}
					/>
				)}
				<div className="task-index-head">
					{!entries.some((entry) => entry.coordinator) && (
						<button className="task-return" type="button" onClick={home}>
							<Icon name="back" size={18} />
							<span className="task-clip">{mainLabel}</span>
						</button>
					)}
					<h1>{t("Task board")}</h1>
					<button
						className="task-blank"
						type="button"
						aria-label={t("New task")}
						onClick={create}
					>
						<Icon name="plus" size={phone ? 22 : 18} />
						{(!phone || !!entries.length) && t("New task")}
					</button>
				</div>
				<SearchField
					value={pages.query}
					onChange={pages.setQuery}
					label={t("Search tasks, conversations and handoffs")}
				/>
				{quick && <WaitingButton work="index" />}
				{query && (
					<button
						type="button"
						className="secondary work-filter"
						aria-pressed={pages.past}
						onClick={pages.togglePast}
					>
						{pages.past && <Icon name="check" size={16} />}
						{t("Include completed and archived")}
					</button>
				)}
				{pages.failed && (
					<p role="alert">
						{t("Could not load tasks.")}{" "}
						<button type="button" className="link-button" onClick={retry}>
							{t("Refresh tasks")}
						</button>
					</p>
				)}
				{!roots.length && !pages.failed && (
					<p role="status">
						{pages.busy
							? t("Loading…")
							: query
								? t("No matching tasks.")
								: t("No tasks yet.")}
					</p>
				)}
				{query ? (
					<>
						{!!roots.length && (
							<p>{plural(roots.length, "{count} result", "{count} results")}</p>
						)}
						{roots.map(render)}
					</>
				) : (
					(["active", "deferred", "regular", "past"] as const).map((group) => {
						const rows = roots.filter((row) => row.group === group);
						return (
							rows.length > 0 && (
								<section key={group}>
									<h2>
										{heading[group]}{" "}
										<span className="task-count">{rows.length}</span>
									</h2>
									{rows.map(render)}
								</section>
							)
						);
					})
				)}
				{!query && (
					<button
						type="button"
						className="link-button task-all work-fold"
						aria-expanded={pages.past}
						onClick={pages.togglePast}
					>
						{heading.past}
						<Icon name="chevron" size={16} />
					</button>
				)}
				{pages.more && (
					<button
						type="button"
						className="secondary work-filter"
						disabled={pages.busy}
						onClick={pages.advance}
					>
						{t("Load more")}
					</button>
				)}
			</div>
			{quick && <WorkFooter leave={leave} />}
		</nav>
	);
}
