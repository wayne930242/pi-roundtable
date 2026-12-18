import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
	TaskCompletedTodosView,
	TaskCompletedTodoView,
} from "../../src/api-types.ts";
import { campaignKey, type TodoLink, todoKey } from "../lib/campaign-link.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { navigate } from "../lib/router.ts";
import { todoPath, validResult } from "../lib/todo-board.ts";
import { useTodoRecord, useTodos } from "../lib/todo-reads.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { usePages } from "../lib/work-pages.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import {
	CampaignMenu,
	type CampaignProps,
	CampaignTabs,
	mark,
	useKnight,
} from "./campaign-history.tsx";
import { Icon } from "./icons.tsx";
import { SearchField } from "./search-field.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { AssignmentHistory, TodoCreator } from "./todo-attribution.tsx";
import { Discussion, TodoUnavailable } from "./todo-discussion.tsx";

type ResultLink = Extract<TodoLink, { kind: "completed" }>;
type Props = CampaignProps & { link: ResultLink };

function ResultRow({
	item,
	query,
	link,
}: {
	item: TaskCompletedTodoView;
	query: string;
	link: ResultLink;
}) {
	const knight = useKnight(item.completedBy);
	const { timeZone } = useConfig();
	return (
		<button
			className="todo-result-row"
			type="button"
			aria-label={item.title}
			aria-current={link.id === item.id || undefined}
			onClick={() => navigate("tasks", todoKey({ ...link, id: item.id }))}
		>
			<Icon name="check" size={16} />
			<strong className="task-clip">{mark(item.title, query)}</strong>
			<small>
				{knight.name} ·{" "}
				{item.completionNumber !== null &&
					`${t("Campaign {number}", { number: item.completionNumber })} · `}
				{when(item.completedAt, timeZone)}
			</small>
		</button>
	);
}

function Result({
	task,
	action,
	detail,
	grant,
	link,
}: Pick<Props, "task" | "action" | "grant" | "link"> & {
	detail: ReturnType<typeof useTodoRecord>;
}) {
	const { item, denied } = detail;
	const { timeZone } = useConfig();
	const phone = useHandoff()?.phone;
	const row = item && validResult(item) ? item : undefined;
	const completion = row?.completionConversationId;
	const knight = useKnight(row?.completedBy ?? null);
	const back = () =>
		navigate("tasks", todoKey({ kind: "completed", taskId: task.id }));
	const open = (cid: string) => navigate("tasks", campaignKey(task.id, cid));
	const body = denied ? (
		<>
			<TodoUnavailable />
			<button type="button" className="secondary" onClick={back}>
				{t("Back to completed to-dos")}
			</button>
		</>
	) : !row ? (
		<p role="status">{t("Loading…")}</p>
	) : (
		<>
			<div className="todo-result-summary">
				<span className="task-state" data-state="completed">
					<Icon name="check" size={16} />
					{t("Completed")}
				</span>
				{!phone && (
					<>
						<h3>{row.title}</h3>
						<small>
							{t("To-do for {title}", {
								title: task.title || t("Untitled task"),
							})}
						</small>
					</>
				)}
				<strong>{t("Result")}</strong>
				<div className="work-text">{row.result}</div>
				<small>
					{t("Result recorded by {name}", { name: knight.name })} ·{" "}
					{when(row.completedAt, timeZone)}
				</small>
				<small>
					<TodoCreator item={row} />
				</small>
				{completion && row.completionNumber !== null && (
					<button
						type="button"
						className="link-button"
						onClick={() => open(completion)}
					>
						{t("Completed in campaign {number}", {
							number: row.completionNumber,
						})}
						<Icon name="chevron" size={16} />
					</button>
				)}
				<button
					type="button"
					className="link-button"
					onClick={() => open(row.sourceConversationId)}
				>
					{t("Open source campaign {number}", { number: row.sourceNumber })}
					<Icon name="chevron" size={16} />
				</button>
			</div>
			<aside className="todo-caution">
				<strong>{t("Existing restrictions still apply")}</strong>
				<br />
				{t(
					"Completing a to-do does not grant approval or lift a hold on publishing.",
				)}
			</aside>
			<Discussion detail={detail} completed />
			<AssignmentHistory grant={grant} link={link} item={row} />
		</>
	);
	return phone ? (
		<>
			<header className="campaign-header">
				<button
					type="button"
					className="task-return"
					aria-label={t("Back to completed to-dos")}
					onClick={back}
				>
					<Icon name="back" />
				</button>
				<div className="todo-heading">
					<h2 className="task-clip">{row?.title ?? t("Completed")}</h2>
					<small>
						{task.title} · {t("Completed")}
					</small>
				</div>
				<CampaignMenu action={action} task={task} />
			</header>
			<div className="task-content">{body}</div>
		</>
	) : (
		<article className="todo-result">{body}</article>
	);
}

export function CompletedTodos(props: Props) {
	const { task, grant, cause, action, link } = props;
	const phone = useHandoff()?.phone;
	const knight = useKnight(task.assignee);
	const todos = useTodos(task.id, cause);
	const { memory, current, refresh } = todos;
	const [search, set] = useState(() => memory.search);
	const { query, depth } = search;
	const filter = useMemo(() => ({ depth, cause: refresh }), [depth, refresh]);
	const list: ResultLink = { kind: "completed", taskId: task.id };
	const onlyDetail = !!(phone && link.id);
	const result = usePages<TaskCompletedTodosView>(
		grant,
		filter,
		onlyDetail ? undefined : `${todoPath(list)}?limit=25`,
		query.trim(),
	);
	const rows = result.pages.flatMap((page) => page.todos ?? []);
	const total = result.pages[0]?.total;
	const invalid =
		!current() ||
		result.failed ||
		rows.some((row) => !validResult(row)) ||
		new Set(rows.map((row) => row.id)).size !== rows.length ||
		result.pages.some(
			(page) =>
				!Array.isArray(page.todos) ||
				!Number.isSafeInteger(page.total) ||
				page.total !== total,
		) ||
		(total !== undefined &&
			(rows.length > total || (!result.more && rows.length !== total)));
	const scroll = useRef<HTMLDivElement>(null);
	const board = useWorkVisit()?.memory.board;
	const key = todoKey(list);
	const ready = !onlyDetail && !invalid && !result.loading;
	useLayoutEffect(() => {
		const el = scroll.current;
		if (!board || !el || !ready) return;
		el.scrollTop = board.position.get(key) ?? 0;
		return () => {
			board.position.set(key, el.scrollTop);
		};
	}, [board, key, ready]);
	function update(query: string) {
		if (scroll.current) scroll.current.scrollTop = 0;
		board?.position.delete(key);
		memory.search = { query, depth: new Map() };
		set(memory.search);
		if (link.id) navigate("tasks", key, { replace: true });
	}
	const listing = (
		<div className="todo-results-list">
			<div className="campaign-search">
				<SearchField
					label={t("Search completed to-dos")}
					value={query}
					onChange={update}
				/>
				<button
					type="button"
					className="icon-button"
					aria-label={t("Refresh to-dos")}
					onClick={() => {
						update(query);
						memory.refresh();
					}}
				>
					<Icon name="refresh" size={16} />
				</button>
			</div>
			{invalid ? (
				<TodoUnavailable />
			) : result.loading ? (
				<p role="status">{t("Loading…")}</p>
			) : (
				<>
					{total !== undefined && (
						<small role="status">
							{plural(
								total,
								"{count} to-do found · Newest first",
								"{count} to-dos found · Newest first",
							)}
						</small>
					)}
					{rows.map((row) => (
						<ResultRow
							key={row.id}
							item={row}
							link={link}
							query={query.trim()}
						/>
					))}
					<div className="campaign-end">
						{result.more ? (
							<button
								type="button"
								className="secondary"
								disabled={result.busy}
								onClick={() => void result.advance()}
							>
								{t("Load more")}
							</button>
						) : !rows.length ? (
							t("No completed to-dos found.")
						) : (
							plural(
								rows.length,
								"Showing {count} to-do",
								"Showing all {count} to-dos",
							)
						)}
					</div>
				</>
			)}
		</div>
	);
	const record = useTodoRecord(grant, todos, link);
	const detail = link.id && (
		<Result
			key={link.id}
			task={task}
			action={action}
			detail={record}
			grant={grant}
			link={link}
		/>
	);
	return (
		<section className="task-detail campaign-list todo-results">
			{onlyDetail ? (
				detail
			) : (
				<>
					<div className="task-toolbar">
						{phone && (
							<button
								type="button"
								className="task-return"
								onClick={() => action({ kind: "back" })}
							>
								<Icon name="back" />
								{t("Task board")}
							</button>
						)}
						<CampaignMenu action={action} task={task} />
					</div>
					<div className="task-content" ref={scroll}>
						<div className="task-heading">
							<TaskPortrait agent={knight} size={phone ? 44 : 64} />
							<div>
								<h2>{task.title || t("Untitled task")}</h2>
								<span>{knight.name}</span>
							</div>
						</div>
						<CampaignTabs
							taskId={task.id}
							active="completed"
							completed={
								invalid || record.denied
									? undefined
									: query.trim()
										? { grant, cause: refresh }
										: total
							}
						/>
						<div className="todo-results-grid">
							{(!link.id || !record.denied) && listing}
							{!invalid && detail}
						</div>
					</div>
				</>
			)}
		</section>
	);
}
