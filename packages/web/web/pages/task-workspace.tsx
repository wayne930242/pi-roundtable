import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { SwipeHandlers } from "../components/switcher.tsx";
import { useTaskDrafts } from "../components/task-composer.tsx";
import { TaskDetail } from "../components/task-detail.tsx";
import { TaskIndex } from "../components/task-index.tsx";
import { useMedia } from "../lib/media.ts";
import { translate as t } from "../lib/messages.ts";
import {
	matchesTarget,
	type TaskView,
	targetKey,
	targetOf,
	taskView,
} from "../lib/task-view.ts";
import type { TaskTarget, TaskWorkspaceProps } from "../lib/task-workspace.ts";
import { installTaskWorkspaceStyle } from "../lib/task-workspace-style.ts";
import { useWorkVisit } from "../lib/work-return.ts";

interface Choice {
	assignmentVersion: number;
	target: TaskTarget;
}

function resolve(view: TaskView, target: TaskTarget) {
	return [...view.current, ...view.previous].find((chat) =>
		matchesTarget(chat, target),
	);
}

/** Remember a manager's read-only selection too, but never carry it into a new assignment. */
function remembered(view: TaskView, choices: Map<string, Choice>) {
	const prior = choices.get(view.task.id);
	if (prior && prior.assignmentVersion === view.task.assignmentVersion) {
		return resolve(view, prior.target) ?? view.current[0];
	}
	return view.current[0];
}

/** A route-controlled split view. Opening either pane or a conversation never starts a turn. */
export function TaskWorkspace(
	props: TaskWorkspaceProps & {
		index?: ReactNode;
		/** The index stands in a pane of its own: this draws only what is open from it. */
		alone?: boolean;
		tabs?: ReactNode;
		closedFooter?: ReactNode;
		segment?: ReactNode;
		surface?: SwipeHandlers | undefined;
	},
) {
	installTaskWorkspaceStyle();
	const { viewer, selection, onAction } = props;
	const phone = useMedia(
		props.index || props.alone ? "(max-width: 1023px)" : "(max-width: 799px)",
	);
	const board = useWorkVisit()?.memory.board;
	const original = props.index || props.alone ? undefined : board;
	const root = useRef<HTMLDivElement>(null);
	const [query, setQuery] = useState(board?.query ?? "");
	const [expanded, setExpanded] = useState(board?.expanded ?? false);
	const [choices, setChoices] = useState(
		board?.choices ?? new Map<string, Choice>(),
	);
	useLayoutEffect(() => {
		if (board) board.choices = choices;
		if (original) Object.assign(original, { expanded, query });
	}, [board, original, choices, expanded, query]);
	const [lastId, setLastId] = useState<string>();
	const draft = useTaskDrafts(props.onSend, props.onFirst);
	const row = useRef<HTMLButtonElement>(null);
	const back = useRef<HTMLButtonElement>(null);
	const views = props.tasks.map((task) => taskView(task, viewer));
	const taskId = selection?.taskId;
	const view = views.find((item) => item.task.id === taskId);
	const selected = !view
		? undefined
		: selection && "conversationId" in selection
			? resolve(view, selection)
			: props.onFirst
				? undefined
				: remembered(view, choices);
	const ready =
		!selected ||
		(props.history &&
			matchesTarget(selected, props.history) &&
			"messages" in props.history);
	const key = props.segment
		? undefined
		: selected
			? targetKey(selected)
			: taskId;
	useLayoutEffect(() => {
		const box = root.current?.querySelector<HTMLElement>(".task-content");
		if (!board || !box || !key || !ready) return;
		box.scrollTop = board.position.get(key) ?? 0;
		return () => {
			board.position.set(key, box.scrollTop);
		};
	}, [board, key, ready]);
	const indexShown =
		!props.alone && (!phone || (!props.segment && selection === null));
	useLayoutEffect(() => {
		const box = root.current?.querySelector<HTMLElement>(".task-index");
		if (!original || !box || !indexShown) return;
		box.scrollTop = original.index;
		return () => {
			original.index = box.scrollTop;
		};
	}, [original, indexShown]);
	useLayoutEffect(() => {
		if (!selected || !view) return;
		const prior = choices.get(selected.taskId);
		if (prior && matchesTarget(selected, prior.target)) return;
		setChoices(
			new Map(choices).set(selected.taskId, {
				assignmentVersion: view.task.assignmentVersion,
				target: targetOf(selected),
			}),
		);
	}, [selected, view, choices]);
	useLayoutEffect(() => {
		if (taskId !== undefined) setLastId(taskId);
		if (!phone) return;
		if (taskId !== undefined) back.current?.focus();
		else row.current?.focus();
	}, [taskId, phone]);
	return (
		<div
			ref={root}
			className="task-workspace"
			data-phone={phone || undefined}
			data-alone={props.alone || undefined}
			data-work-swipe={props.surface ? true : undefined}
			{...props.surface}
		>
			{indexShown &&
				(props.index ?? (
					<TaskIndex
						phone={phone}
						mainLabel={props.mainLabel}
						views={views}
						viewer={viewer}
						currentId={taskId ?? lastId}
						rowRef={row}
						onAction={onAction}
						query={query}
						search={props.search}
						onQuery={(value) => {
							setQuery(value);
							props.onSearch?.(value);
						}}
						expanded={expanded}
						showPast={() => setExpanded(true)}
						open={(item) => {
							const chat = item.current.length
								? remembered(item, choices)
								: undefined;
							onAction({
								kind: "open",
								selection: chat ? targetOf(chat) : { taskId: item.task.id },
							});
						}}
					/>
				))}
			{props.segment ??
				(selection !== null ? (
					<TaskDetail
						key={taskId}
						phone={phone}
						tabs={props.tabs}
						closedFooter={props.closedFooter}
						backRef={back}
						view={view}
						selected={selected}
						history={props.history}
						viewer={viewer}
						onAction={onAction}
						draft={draft}
						onFirst={props.onFirst}
						busy={props.busy}
						onRetry={props.onRetry}
					/>
				) : (
					!phone &&
					!props.alone && (
						<p className="task-choose">
							{t("Select a task to see its conversations.")}
						</p>
					)
				))}
		</div>
	);
}
