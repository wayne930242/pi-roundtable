import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
	CampaignHistoryView,
	CampaignRecord,
	TaskClosingView,
	TaskCompletedTodosView,
	TaskSummaryView,
} from "../../src/api-types.ts";
import {
	campaignPath,
	campaignSession,
	canAsk,
	useCampaignRecord,
} from "../lib/campaign-history.ts";
import { installCampaignHistoryStyle } from "../lib/campaign-history-style.ts";
import {
	type CampaignMode,
	type CampaignSearch,
	campaignKey,
	todoKey,
} from "../lib/campaign-link.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { navigate } from "../lib/router.ts";
import { useCampaignRepeat } from "../lib/standing-overview.ts";
import { conversationPreview, taskDirectory } from "../lib/task-board-model.ts";
import type { TaskGrant } from "../lib/task-board-reads.ts";
import { targetKey } from "../lib/task-view.ts";
import type { TaskAction } from "../lib/task-workspace.ts";
import { completedCount, todoPath } from "../lib/todo-board.ts";
import type { TodoProps } from "../lib/todo-reads.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { usePages } from "../lib/work-pages.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { CampaignHint } from "./campaign-hint.tsx";
import { Icon } from "./icons.tsx";
import { SearchField } from "./search-field.tsx";
import { TaskPortrait } from "./task-index.tsx";

export interface CampaignProps {
	task: TaskSummaryView;
	grant: TaskGrant;
	cause: object;
	action(action: TaskAction): void;
}

/** The completed endpoint counts matches, not the entire task when filtered. */
function CompletedCount({
	taskId,
	grant,
	cause,
}: TodoProps & { taskId: string }) {
	const filter = useMemo(
		() => ({ cause, depth: new Map<string, number>() }),
		[cause],
	);
	const path = todoPath({ kind: "completed", taskId });
	const result = usePages<TaskCompletedTodosView>(
		grant,
		filter,
		`${path}?limit=1`,
		"",
	);
	return result.failed ? null : completedCount(result.pages[0]);
}

export function CampaignTabs({
	taskId,
	active = false,
	count,
	completed,
}: {
	taskId: string;
	active?: boolean | "completed";
	count?: number;
	completed?: number | TodoProps;
}) {
	installCampaignHistoryStyle();
	const todos = useHandoff()?.todos;
	return (
		<nav className="campaign-tabs">
			<button
				type="button"
				aria-current={!active ? "page" : undefined}
				onClick={() => navigate("tasks", `task:${taskId}`)}
			>
				{t("Task overview")}
			</button>
			<button
				type="button"
				aria-current={active === true ? "page" : undefined}
				aria-label={t("Campaigns")}
				onClick={() => navigate("tasks", campaignKey(taskId))}
			>
				{t("Campaigns")} {count}
			</button>
			{todos && (
				<button
					type="button"
					aria-current={active === "completed" ? "page" : undefined}
					aria-label={t("Completed")}
					onClick={() =>
						navigate("tasks", todoKey({ kind: "completed", taskId }))
					}
				>
					{t("Completed")}{" "}
					{typeof completed === "object" ? (
						<CompletedCount taskId={taskId} {...completed} />
					) : (
						completed
					)}
				</button>
			)}
		</nav>
	);
}

export function CampaignMenu({
	task,
	action,
}: Pick<CampaignProps, "task" | "action">) {
	return (
		<button
			type="button"
			className="icon-button task-menu"
			aria-label={t("Task actions")}
			onClick={(event) =>
				action({ kind: "menu", taskId: task.id, anchor: event.currentTarget })
			}
		>
			<Icon name="more" />
		</button>
	);
}

export function useKnight(name: string | null) {
	const book = useHandoff();
	const rule = book && taskDirectory(book).find((r) => r.name === name);
	return {
		available: !!rule,
		assignable: !!book?.rules.some((r) => r.name === name),
		name: rule?.displayName || name || t("Unassigned"),
		spec: rule?.character,
	};
}

export function mark(text: string, query: string) {
	const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
	return index < 0 ? (
		text
	) : (
		<>
			{text.slice(0, index)}
			<mark>{text.slice(index, index + query.length)}</mark>
			{text.slice(index + query.length)}
		</>
	);
}

export function Closing({
	closing,
	query = "",
}: {
	closing: TaskClosingView;
	query?: string;
}) {
	const { timeZone } = useConfig();
	const knight = useKnight(closing.agent);
	const phone = useHandoff()?.phone;
	return (
		<section className="campaign-closing">
			<header>
				<Icon name="notes" size={17} />
				<strong>{t("Closing record")}</strong>
				<small>
					{!phone && `${knight.name} · `}
					<time dateTime={closing.closedAt}>
						{when(closing.closedAt, timeZone)}
					</time>
				</small>
			</header>
			<dl>
				<dt>{t("Result")}</dt>
				<dd>{mark(closing.result, query)}</dd>
				<dt>{phone ? t("Evidence") : t("Supporting evidence")}</dt>
				<dd>{mark(closing.evidence, query)}</dd>
				<dt>{phone ? t("Unfinished") : t("Unfinished work")}</dt>
				<dd>{mark(closing.unfinished.join("\n") || t("None"), query)}</dd>
			</dl>
			{phone && (
				<small>
					{t("Submitted by {name} · Result recorded", { name: knight.name })}
				</small>
			)}
		</section>
	);
}

function Expanded({
	task,
	grant,
	cause,
	supportsStanding,
	record,
	query,
	open,
}: Pick<CampaignProps, "task" | "grant" | "cause"> & {
	supportsStanding: boolean;
	record: CampaignRecord;
	query: string;
	open(mode?: CampaignMode): void;
}) {
	const knight = useKnight(record.agent);
	const repeat = useCampaignRepeat(task, grant, cause, supportsStanding);
	const ask = canAsk(task, record) && knight.available;
	return (
		<>
			{record.closing && <Closing closing={record.closing} query={query} />}
			<div className="campaign-options">
				{record.closing && ask ? (
					<>
						<button
							type="button"
							className="secondary"
							onClick={() => open("followup")}
						>
							{t("Ask about this campaign")}
						</button>
						{repeat && (
							<button type="button" onClick={() => open("again")}>
								{t("Run again with current data")}
							</button>
						)}
						<CampaignHint record={record} repeat={repeat} />
					</>
				) : (
					<button type="button" className="secondary" onClick={() => open()}>
						{t("Open campaign thread")}
					</button>
				)}
			</div>
		</>
	);
}

function fresh(query = "", include = false): CampaignSearch {
	return { query, include, depth: new Map() };
}

export function CampaignHistory({
	task,
	grant,
	cause,
	action,
	supportsStanding,
}: CampaignProps & { supportsStanding: boolean }) {
	const board = useWorkVisit()?.memory.board;
	const phone = useHandoff()?.phone;
	const { timeZone } = useConfig();
	const knight = useKnight(task.assignee);
	const [search, set] = useState(
		() => board?.campaignSearch.get(task.id) ?? fresh(),
	);
	// Paging mutates depth without changing the query. Remember even an unfiltered
	// search so Files and an exact thread can restore the same visible window.
	useLayoutEffect(() => {
		board?.campaignSearch.set(task.id, search);
	}, [board, task.id, search]);
	const { query, include, depth, expanded } = search;
	const filter = useMemo(() => ({ depth }), [depth]);
	const needle = query.trim();
	const path = `${campaignPath(task.id)}?limit=25${include ? "&includeClosings=1" : ""}`;
	const result = usePages<CampaignHistoryView>(grant, filter, path, needle);
	const first = result.pages[0];
	const rows = result.pages.flatMap((page) => page.campaigns);
	const ids = new Set(rows.map((row) => row.conversationId));
	const invalid =
		result.failed ||
		ids.size !== rows.length ||
		rows.some(
			(row) =>
				!campaignSession(task, row) ||
				board?.revocations.get(targetKey(row)) !==
					result.revocations?.get(targetKey(row)),
		) ||
		(!!first &&
			(board?.revocations.get(`task:${task.id}`) !==
				result.revocations?.get(`task:${task.id}`) ||
				!Number.isSafeInteger(first.total) ||
				!Number.isSafeInteger(first.matches) ||
				first.matches > first.total ||
				first.matches < rows.length ||
				(!result.more && rows.length !== first.matches))) ||
		result.pages.some(
			(p) => p.total !== first?.total || p.matches !== first?.matches,
		);
	const { record, denied } = useCampaignRecord(
		grant,
		cause,
		task,
		!invalid && expanded && ids.has(expanded) ? expanded : undefined,
	);
	const box = useRef<HTMLDivElement>(null);
	const key = campaignKey(task.id);
	const ready = !!first && !invalid && !denied;
	useLayoutEffect(() => {
		const el = box.current;
		if (!board || !el || !ready) return;
		el.scrollTop = board.position.get(key) ?? 0;
		return () => {
			board.position.set(key, el.scrollTop);
		};
	}, [board, key, ready]);
	function update(next: CampaignSearch) {
		if (next.depth !== depth) {
			board?.position.delete(key);
			if (box.current) box.current.scrollTop = 0;
		}
		set(next);
	}
	function open(cid: string, mode?: CampaignMode) {
		const link = task.sessions.find((s) => s.conversationId === cid);
		if (!link) return;
		if (mode) board?.campaignMode.set(targetKey(link), mode);
		navigate("tasks", campaignKey(task.id, cid));
	}
	return (
		<section className="task-detail campaign-list">
			<div className="task-toolbar">
				{phone && (
					<button
						className="task-return"
						type="button"
						onClick={() => action({ kind: "back" })}
					>
						<Icon name="back" />
						{t("Task board")}
					</button>
				)}
				<CampaignMenu action={action} task={task} />
			</div>
			<div ref={box} className="task-content">
				<div className="task-heading">
					<TaskPortrait agent={knight} size={phone ? 44 : 64} />
					<div>
						<h2>{task.title || t("Untitled task")}</h2>
						<span>
							{knight.name}
							{ready &&
								first &&
								` · ${plural(first.total, "{count} campaign", "{count} campaigns")}`}
						</span>
					</div>
				</div>
				<CampaignTabs
					taskId={task.id}
					active
					completed={{ grant, cause }}
					count={ready ? first?.total : undefined}
				/>
				<div className="campaign-search">
					<SearchField
						label={t("Search campaigns")}
						value={query}
						onChange={(q) => update(fresh(q, include))}
					/>
					<button
						type="button"
						className="secondary"
						aria-pressed={include}
						onClick={() => update(fresh(query, !include))}
					>
						{include && <Icon name="check" size={16} />}
						{t("Include closing records")}
					</button>
					{ready && first && (
						<small role="status">
							{plural(
								first.matches,
								"{count} campaign found · Newest first",
								"{count} campaigns found · Newest first",
							)}
						</small>
					)}
					<button
						type="button"
						className="icon-button"
						aria-label={t("Refresh campaigns")}
						onClick={() => update(fresh(query, include))}
					>
						<Icon name="refresh" size={16} />
					</button>
				</div>
				{invalid || denied ? (
					<p role="alert">
						{t("Campaigns unavailable. Refresh to try again.")}
					</p>
				) : !first ? (
					<p role="status">{t("Loading…")}</p>
				) : (
					<>
						{rows.map((row) => {
							const id = row.conversationId;
							const show = expanded === id;
							const label = t("Campaign {number}", { number: row.number });
							return (
								<article
									key={id}
									className="campaign-row"
									data-expanded={show || undefined}
								>
									<button
										type="button"
										className="campaign-summary"
										aria-label={label}
										aria-expanded={phone ? undefined : show}
										onClick={() => {
											if (phone) open(id);
											else
												update({ ...search, expanded: show ? undefined : id });
										}}
									>
										<strong>{label}</strong>
										<span className="task-clip">
											{when(row.startedAt, timeZone)} ·{" "}
											{mark(row.title || row.agent, needle)}
										</span>
										<small
											className="task-state"
											data-state={row.closed ? "completed" : "working"}
										>
											{row.closed ? (
												<Icon name="check" size={15} />
											) : (
												<span className="task-mark" />
											)}
											{row.closed ? t("Closed") : t("Not closed")}
										</small>
										{!show && (
											<small className="task-clip">
												{row.closed
													? t("Closing record")
													: t("No closing record yet")}{" "}
												·{" "}
												{mark(
													conversationPreview(
														row.preview,
														row.closed ? undefined : row.webhookName,
													),
													needle,
												)}
											</small>
										)}
									</button>
									{show &&
										(record ? (
											<Expanded
												supportsStanding={supportsStanding}
												grant={grant}
												cause={cause}
												task={task}
												record={record}
												query={needle}
												open={(mode) => open(id, mode)}
											/>
										) : (
											<p role="status">{t("Loading…")}</p>
										))}
								</article>
							);
						})}
						<div className="campaign-end">
							{result.more ? (
								<button
									type="button"
									className="secondary"
									disabled={result.busy}
									onClick={() => void result.advance()}
								>
									{t("Load more campaigns")}
								</button>
							) : rows.length ? (
								plural(
									rows.length,
									"Showing all {count} campaign",
									"Showing all {count} campaigns",
								)
							) : (
								t("No matching campaigns.")
							)}
						</div>
					</>
				)}
			</div>
		</section>
	);
}
