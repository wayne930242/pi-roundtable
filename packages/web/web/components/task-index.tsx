import type { Ref } from "react";
import { listPreview } from "../../src/list-preview.ts";
import { useCharacterStyle } from "../lib/look.ts";
import { translate as t } from "../lib/messages.ts";
import {
	conversationCount,
	groupLabel,
	includesQuery,
	stateLabel,
	type TaskView,
} from "../lib/task-view.ts";
import type { TaskAgent, TaskWorkspaceProps } from "../lib/task-workspace.ts";
import { Character } from "./character.tsx";
import { Icon } from "./icons.tsx";
import { SearchField } from "./search-field.tsx";

export function TaskPortrait({
	agent,
	size,
}: {
	agent: TaskAgent | null;
	size: number;
}) {
	const { look } = useCharacterStyle();
	return agent ? (
		<Character
			look={look}
			name={agent.name}
			spec={agent.spec}
			size={size}
			live={false}
		/>
	) : (
		<span className="task-vacant" style={{ width: size, height: size }}>
			<Icon name="plus" size={18} />
		</span>
	);
}

function StateMark({ state }: { state: TaskView["state"] }) {
	if (state === "completed" || state === "archived")
		return (
			<Icon size={15} name={state === "completed" ? "check" : "archive"} />
		);
	return <span className="task-mark" aria-hidden="true" />;
}

function TaskLabel({ view, phone }: { view: TaskView; phone: boolean }) {
	const { task, title, current, state, invoked } = view;
	const preview =
		current[0]?.preview ||
		listPreview(task.progress ?? "") ||
		(current.length ? t("No messages yet.") : undefined);
	const subtitle = phone
		? preview ||
			(task.assignee && !current.length
				? t("Rule: {name} · No conversation yet", { name: task.assignee.name })
				: t("No conversation yet"))
		: [
				task.assignee && !invoked
					? t("Rule: {name}", { name: task.assignee.name })
					: task.assignee?.name,
				current.length > 1 && conversationCount(current.length),
			]
				.filter(Boolean)
				.join(" · ");
	return (
		<>
			<TaskPortrait agent={task.assignee} size={phone ? 36 : 32} />
			<span className="task-label">
				<span className="task-line">
					<strong
						className="task-clip"
						data-empty={!task.title.trim() || undefined}
					>
						{title}
					</strong>
					<span className="task-when">
						{phone && current.length > 1
							? t("{count} chats · {date}", {
									count: current.length,
									date: task.updated,
								})
							: task.updated}
					</span>
				</span>
				<span className="task-line task-note">
					<span className="task-state" data-state={state}>
						<StateMark state={state} />
						{stateLabel(state)}
					</span>
					{subtitle && <span className="task-clip">· {subtitle}</span>}
				</span>
			</span>
		</>
	);
}

interface IndexProps
	extends Pick<
		TaskWorkspaceProps,
		"mainLabel" | "onAction" | "viewer" | "search"
	> {
	phone: boolean;
	views: TaskView[];
	currentId?: string;
	rowRef: Ref<HTMLButtonElement>;
	query: string;
	onQuery(query: string): void;
	expanded: boolean;
	showPast(): void;
	open(view: TaskView): void;
}

export function TaskIndex(props: IndexProps) {
	const { phone, onAction, query, search } = props;
	const needle = query.trim().toLowerCase();
	const extra = new Set(search?.query === query ? search.taskIds : []);
	const found = needle
		? props.views.filter(
				(view) => extra.has(view.task.id) || includesQuery(view, needle),
			)
		: props.views;
	const limit = phone ? 2 : 3;
	return (
		<nav className="task-index" aria-label={t("Task board")}>
			<div className="task-index-head">
				<button
					className="task-return"
					type="button"
					onClick={() => onAction({ kind: "main" })}
				>
					<Icon name="back" size={18} />
					<span className="task-clip">{props.mainLabel}</span>
				</button>
				<h1>{t("Task board")}</h1>
				{props.viewer === "manager" && (
					<button
						className="task-blank"
						type="button"
						aria-label={t("Blank task")}
						onClick={() => onAction({ kind: "blank" })}
					>
						<Icon name="plus" size={phone ? 22 : 18} />
						{!phone && t("Blank task")}
					</button>
				)}
			</div>
			<SearchField
				value={query}
				onChange={props.onQuery}
				label={
					phone
						? t("Search tasks, including completed and archived")
						: t("Search tasks, including past tasks")
				}
			/>
			{!found.length && (
				<p role="status">
					{needle ? t("No matching tasks.") : t("No tasks yet.")}
				</p>
			)}
			{(["active", "deferred", "past"] as const).map((group) => {
				const rows = found.filter((view) => view.group === group);
				if (!rows.length) return null;
				const folded =
					group === "past" &&
					!needle &&
					!props.expanded &&
					rows.length > limit &&
					!rows.slice(limit).some((view) => view.task.id === props.currentId);
				return (
					<section key={group}>
						<h2>
							{groupLabel(group)}{" "}
							<span className="task-count">{rows.length}</span>
						</h2>
						{(folded ? rows.slice(0, limit) : rows).map((view) => {
							const selected = view.task.id === props.currentId;
							return (
								<button
									className="task-row"
									key={view.task.id}
									ref={selected ? props.rowRef : undefined}
									type="button"
									aria-current={selected ? "true" : undefined}
									onClick={() => props.open(view)}
								>
									<TaskLabel view={view} phone={phone} />
								</button>
							);
						})}
						{folded && (
							<button
								className="link-button task-all"
								type="button"
								onClick={props.showPast}
							>
								{t("View all {count} past tasks", { count: rows.length })}
								<Icon name="chevron" size={18} />
							</button>
						)}
					</section>
				);
			})}
		</nav>
	);
}
