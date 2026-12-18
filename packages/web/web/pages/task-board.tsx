import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TaskSummaryView } from "../../src/api-types.ts";
import {
	CampaignHistory,
	CampaignTabs,
} from "../components/campaign-history.tsx";
import { CampaignThread } from "../components/campaign-thread.tsx";
import { HandoffEditor } from "../components/handoff-editor.tsx";
import { Loading } from "../components/states.tsx";
import { SwitcherDrawer, useSwitcher } from "../components/switcher.tsx";
import { TaskActions } from "../components/task-actions.tsx";
import { TaskRuleSheet } from "../components/task-rule-sheet.tsx";
import { StandingBoard } from "../components/todo-board.tsx";
import { TodoPane } from "../components/todo-pane.tsx";
import { WorkDetail } from "../components/work-detail.tsx";
import { WorkIndex } from "../components/work-index.tsx";
import { NewTask, type NewWork } from "../components/work-new.tsx";
import { useSelector } from "../lib/app-store.ts";
import { campaignLink } from "../lib/campaign-link.ts";
import { useConfig } from "../lib/config.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { useMedia } from "../lib/media.ts";
import { translate as t } from "../lib/messages.ts";
import { listedCoordinator } from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { workspaceTasks } from "../lib/task-board-model.ts";
import { useTaskBook } from "../lib/task-board-reads.ts";
import { useTaskWrites } from "../lib/task-board-writes.ts";
import { keyForTask, targetOf, taskView } from "../lib/task-view.ts";
import type { TaskAction } from "../lib/task-workspace.ts";
import { hasStandingBoard } from "../lib/todo-board.ts";
import { HandoffContext } from "../lib/work-handoff.ts";
import { useWorkPages } from "../lib/work-pages.ts";
import { taskMemory, useWorkVisit } from "../lib/work-return.ts";
import { segmentKey, segmentLink } from "../lib/work-segment.ts";
import css from "../styles/task-board.css" with { type: "text" };
import workspaceCss from "../styles/task-workspace.css" with { type: "text" };
import handoffCss from "../styles/work-handoff.css" with { type: "text" };
import workCss from "../styles/work-index.css" with { type: "text" };
import { TaskWorkspace } from "./task-workspace.tsx";

interface BoardProps {
	routeKey: string | undefined;
	rail?: { current: string; close?(then: () => void): void };
}

/** Nothing in the workspace, including pending drafts and dialogs, outlives the socket owner. */
export default function TaskBoardPage(props: BoardProps) {
	const owner = useSelector((state) => state.principal?.id);
	return owner ? (
		<OwnerBoard key={owner} owner={owner} {...props} />
	) : (
		<Loading />
	);
}

type Sheet =
	| { mode: "new"; flow: string; panel: NewWork; routeKey?: string }
	| { mode: "create" }
	| { mode: "menu" | "assign"; original: TaskSummaryView; routeKey?: string };

function OwnerBoard({ owner, routeKey, rail }: BoardProps & { owner: string }) {
	installStyle("task-board", css);
	installStyle("task-workspace", workspaceCss);
	installStyle("work-index", workCss);
	installStyle("work-handoff", handoffCss);
	const phone = useMedia("(max-width: 1023px)");
	const config = useConfig();
	const mainLabel = useSelector((state) => {
		const key = listedCoordinator(state);
		const view = key ? state.rooms[key]?.view : undefined;
		return view?.displayName || view?.name || t("Back");
	});
	const visit = useWorkVisit();
	const memory = visit?.memory;
	const segment = useMemo(() => segmentLink(routeKey), [routeKey]);
	const campaign = useMemo(
		() => (rail ? undefined : campaignLink(routeKey)),
		[rail, routeKey],
	);
	const [segmentRetry, retrySegment] = useState(0);
	const data = useTaskBook(
		owner,
		segment || rail
			? undefined
			: campaign
				? `task:${campaign.taskId}`
				: (visit?.routeKey ?? routeKey),
		!!rail,
		campaign,
	);
	const { book, task, history, selection, session, denied } = data;
	const pages = useWorkPages(data.grant, data.listed);
	const supported =
		!campaign?.todo || (book?.campaigns && book.todos === true && !data.failed);
	const remember =
		supported &&
		(campaign?.todo?.kind !== "standing" || (task && hasStandingBoard(task)));
	useLayoutEffect(() => {
		if (!memory) return;
		if (denied) {
			memory.board = taskMemory();
			memory.last = { pane: "" };
		} else if (rail) return;
		else if (segment) memory.last = { pane: "segment", link: segment };
		else if (task && remember && (!campaign?.conversationId || session)) {
			memory.last = {
				pane: "tasks",
				taskId: task.id,
				...(campaign && { campaigns: true as const, todo: campaign.todo }),
				...(session && {
					session: { ...targetOf(session), agent: session.agent },
				}),
			};
		} else memory.last = { pane: "tasks" };
	}, [memory, denied, task, session, segment, rail, campaign, remember]);
	const [sheet, setSheet] = useState<Sheet | undefined>(() =>
		!rail && memory?.board.create
			? {
					mode: "new",
					flow: crypto.randomUUID(),
					panel: { kind: "choose" },
					routeKey,
				}
			: undefined,
	);
	useLayoutEffect(() => {
		if (memory && !rail) memory.board.create = false;
	}, [memory, rail]);
	const flow = sheet?.mode === "new" ? sheet.flow : undefined;
	const visibleSheet = useRef(sheet);
	useLayoutEffect(() => {
		visibleSheet.current = sheet;
		if (!memory || sheet?.mode !== "new") return;
		const board = memory.board;
		const { flow, panel } = sheet;
		if (panel.kind === "direct") board.newTasks.set(flow, panel.assignee);
		else if (panel.kind === "handoff" && !board.newTasks.has(flow))
			board.newTasks.set(flow, null);
		return () => {
			if (
				!board.handoffs.has(flow) &&
				!board.drafts.has(JSON.stringify([flow, 0]))
			)
				board.newTasks.delete(flow);
		};
	}, [sheet, memory]);
	const writes = useTaskWrites(data, routeKey, sheet);
	// A delayed save or a sheet's closing animation can finish after another form opened.
	const close = () => setSheet((held) => (held === sheet ? undefined : held));
	// Retain local form state, not its DOM, while this exact assignment is rechecked.
	const suspended = data.checking || (!task && !data.detail && !data.failed);
	if (
		sheet &&
		sheet.mode !== "create" &&
		(sheet.routeKey !== routeKey ||
			(sheet.mode !== "new" &&
				!suspended &&
				(sheet.original.id !== task?.id ||
					sheet.original.assignmentVersion !== task.assignmentVersion)))
	)
		close();
	function action(input: TaskAction) {
		switch (input.kind) {
			case "main":
				return navigate("");
			case "back":
				return navigate("tasks");
			case "blank":
				return setSheet({
					mode: "new",
					flow: crypto.randomUUID(),
					panel: { kind: "choose" },
					routeKey,
				});
			case "switch":
			case "open":
				return navigate("tasks", keyForTask(input.selection));
			case "stop":
				return writes.stop(input.target);
			case "assign":
			case "menu":
				if (task && task.id === input.taskId)
					setSheet({
						mode: input.kind,
						original: task,
						routeKey,
					});
				return;
			case "new":
			case "start":
				if (
					task?.id === input.taskId &&
					task.assignmentVersion === input.assignmentVersion
				) {
					if (input.kind === "new") void writes.prepare();
					else void writes.start(input.target);
				}
		}
	}
	const switcher = useSwitcher(
		phone &&
			!!visit &&
			!rail &&
			!sheet &&
			!denied &&
			!data.checking &&
			!!(task || segment),
	);
	const leave =
		rail?.close ?? (switcher.enabled ? switcher.drawer.close : undefined);
	const go = (then: () => void) => (leave ? leave(then) : then());
	function open(key: string) {
		if (rail || key !== routeKey) return go(() => navigate("tasks", key));
		if (switcher.enabled) switcher.drawer.close();
		// Picking a restored result may not change the URL. Retry the denied
		// detail itself without remounting a readable conversation or its draft.
		if (segment) {
			if (memory?.board.unavailable.has(segmentKey(segment)))
				retrySegment((n) => n + 1);
		} else if (!data.detail) data.recheck();
		else if (history && "error" in history) data.refresh();
	}
	if (data.denied)
		return (
			<div className="page">
				<p role="alert">{t("Task unavailable.")}</p>
				<button type="button" onClick={() => go(() => navigate(""))}>
					{t("Back")}
				</button>
			</div>
		);
	const error = data.failed ? t("Could not load tasks.") : writes.error;
	const index = book && (
		<WorkIndex
			pages={pages}
			views={workspaceTasks(
				{ ...book, tasks: pages.tasks },
				data.cards,
				undefined,
				config.timeZone,
				writes.busy,
			).map((task) => taskView(task, "manager"))}
			phone={phone}
			currentRoom={rail?.current}
			selected={
				segment ? segmentKey(segment) : task ? `task:${task.id}` : undefined
			}
			mainLabel={mainLabel}
			open={open}
			home={() => go(() => navigate(""))}
			retry={() => {
				pages.refresh();
				data.refresh();
			}}
			create={() => {
				if (!rail) return go(() => action({ kind: "blank" }));
				go(() => {
					if (memory) memory.board.create = true;
					navigate("tasks");
				});
			}}
		/>
	);
	if (rail)
		return (
			<div className="task-workspace work-rail" data-phone={phone || undefined}>
				{data.checking || !book ? (
					error ? (
						<p role="alert">
							{error}{" "}
							<button type="button" onClick={data.refresh}>
								{t("Refresh tasks")}
							</button>
						</p>
					) : (
						<Loading />
					)
				) : (
					index
				)}
			</div>
		);
	const panel =
		sheet?.mode === "new" && sheet.routeKey === routeKey
			? sheet.panel
			: undefined;
	const chooser = panel && flow && (
		<NewTask
			key={flow}
			flow={flow}
			panel={panel}
			close={() => {
				// A dismissal animation can finish after the owner moved to another form.
				if (visibleSheet.current !== sheet) return;
				if (panel.kind === "handoff") memory?.board.handoffs.delete(flow);
				else memory?.board.drafts.delete(JSON.stringify([flow, 0]));
				close();
			}}
			show={(panel, resume = flow) =>
				setSheet({ mode: "new", flow: resume, panel, routeKey })
			}
			// Only pre-paging hosts omit `more` on a listing requested with a limit.
			legacyCreate={
				book && book.more === undefined
					? () => setSheet({ mode: "create" })
					: undefined
			}
		/>
	);
	const overlay = phone && panel?.kind === "choose";
	const tasks =
		book &&
		workspaceTasks(
			book,
			data.cards,
			data.detail,
			config.timeZone,
			writes.busy,
			history,
		);
	const campaignProps = task && {
		task,
		grant: data.grant,
		cause: data.cause,
		action,
	};
	const campaignPane =
		campaign &&
		(campaignProps && book?.campaigns && !data.failed && supported ? (
			campaign.todo ? (
				<TodoPane
					key={campaign.taskId}
					link={campaign.todo}
					{...campaignProps}
				/>
			) : campaign.conversationId ? (
				<CampaignThread
					key={routeKey}
					cid={campaign.conversationId}
					{...campaignProps}
					history={history}
					retry={data.refresh}
					chat={tasks
						?.find((item) => item.id === campaign.taskId)
						?.conversations.find(
							(chat) => chat.conversationId === campaign.conversationId,
						)}
				/>
			) : (
				<CampaignHistory key={campaign.taskId} {...campaignProps} />
			)
		) : (
			<section className="task-detail">
				<button
					type="button"
					className="task-return"
					onClick={() => action({ kind: "back" })}
				>
					{t("Back to task board")}
				</button>
				<p role="status">
					{data.failed || !book?.campaigns || data.detail
						? t("Task unavailable.")
						: t("Loading…")}
				</p>
			</section>
		));
	const tabs = task && book?.campaigns && (
		<>
			<CampaignTabs
				taskId={task.id}
				completed={data.failed ? undefined : campaignProps}
			/>
			{book.todos === true && !data.failed && (
				<StandingBoard task={task} grant={data.grant} cause={data.cause} />
			)}
		</>
	);
	const editor = task?.work && !task.work.initial && task.status === "open" && (
		<HandoffEditor
			key={task.id}
			original={task}
			tabs={task.sessions.length > 0 && tabs}
			onClose={() => navigate("tasks")}
			onMenu={() => setSheet({ mode: "menu", original: task, routeKey })}
		/>
	);
	return (
		<>
			{!data.grant.connected ? (
				<p role="status">{t("Reconnecting…")}</p>
			) : (
				error && (
					<div role="alert" className="task-warning">
						{error}
						<button
							type="button"
							className="link-button"
							onClick={() => {
								writes.clearError();
								data.refresh();
							}}
						>
							{t("Refresh tasks")}
						</button>
					</div>
				)
			)}
			{!book ? (
				data.failed ? (
					<button type="button" onClick={() => navigate("")}>
						{mainLabel}
					</button>
				) : (
					<Loading />
				)
			) : (
				<>
					{data.checking ? (
						<Loading />
					) : (
						<HandoffContext.Provider
							value={{
								rules: book.rules,
								writes,
								phone,
								todos: book.todos === true,
							}}
						>
							<TaskWorkspace
								index={index}
								tabs={tabs}
								surface={switcher.enabled ? switcher.surface : undefined}
								segment={
									(!overlay && chooser) ||
									campaignPane ||
									editor ||
									(segment && (
										<WorkDetail
											key={JSON.stringify([routeKey, segmentRetry])}
											link={segment}
											grant={data.grant}
											phone={phone}
										/>
									))
								}
								mainLabel={mainLabel}
								viewer="manager"
								tasks={tasks ?? []}
								selection={selection}
								history={history}
								busy={writes.busy}
								onAction={action}
								onSend={writes.onSend}
								onFirst={writes.onFirst}
								onRetry={data.refresh}
							/>
							{switcher.enabled && (
								<SwitcherDrawer {...switcher.drawer} label={t("Task board")}>
									<div className="task-workspace work-rail" data-phone>
										{index}
									</div>
								</SwitcherDrawer>
							)}
							{overlay && chooser}
						</HandoffContext.Provider>
					)}
					{sheet &&
						sheet.mode !== "new" &&
						(sheet.mode === "create" ? (
							<TaskRuleSheet
								mainLabel={mainLabel}
								rules={book.rules}
								mode="create"
								suspended={data.checking}
								onCancel={close}
								onSubmit={async ({ title, agent }) => {
									const ok = await writes.create({ title, assignee: agent });
									if (ok) close();
									return ok;
								}}
							/>
						) : (
							<TaskActions
								key={sheet.original.id}
								task={task ?? sheet.original}
								suspended={suspended}
								mainLabel={mainLabel}
								mode={sheet.mode}
								rules={book.rules}
								change={writes.change}
								onClose={close}
							/>
						))}
				</>
			)}
		</>
	);
}
