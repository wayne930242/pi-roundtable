import { useMemo, useState } from "react";
import { BoardPanes } from "../components/board-panes.tsx";
import { CampaignPane } from "../components/campaign-pane.tsx";
import { ClosedChoice } from "../components/campaign-thread.tsx";
import { OverviewRoute } from "../components/standing-overview.tsx";
import { standingReview } from "../components/standing-proposal.tsx";
import { Loading } from "../components/states.tsx";
import { SwitcherDrawer, useSwitcher } from "../components/switcher.tsx";
import { TaskActions } from "../components/task-actions.tsx";
import { boardPlace, TaskColumn } from "../components/task-column.tsx";
import { TaskTop } from "../components/task-notes.tsx";
import { TaskRuleSheet } from "../components/task-rule-sheet.tsx";
import { WorkDetail } from "../components/work-detail.tsx";
import { WorkIndex } from "../components/work-index.tsx";
import { NewTask } from "../components/work-new.tsx";
import { WorkRail } from "../components/work-rail.tsx";
import { useSelector } from "../lib/app-store.ts";
import { campaignLink } from "../lib/campaign-link.ts";
import { openListing } from "../lib/column-pages.ts";
import { useConfig } from "../lib/config.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { useMedia } from "../lib/media.ts";
import { translate as t } from "../lib/messages.ts";
import { onScreen } from "../lib/pane.ts";
import { listedCoordinatorName } from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { useStandingProposal } from "../lib/standing-proposal.ts";
import { workspaceTasks } from "../lib/task-board-model.ts";
import { useTaskBook } from "../lib/task-board-reads.ts";
import { useTaskWrites } from "../lib/task-board-writes.ts";
import { useTaskReturn } from "../lib/task-return.ts";
import { useTaskSheet } from "../lib/task-sheet.ts";
import { keyForTask, taskView } from "../lib/task-view.ts";
import type { TaskAction } from "../lib/task-workspace.ts";
import { installTaskWorkspaceStyle } from "../lib/task-workspace-style.ts";
import { HandoffContext } from "../lib/work-handoff.ts";
import { useWorkPages } from "../lib/work-pages.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { segmentKey, segmentLink } from "../lib/work-segment.ts";
import { installWorkStyle } from "../lib/work-style.ts";
import css from "../styles/task-board.css" with { type: "text" };
import handoffCss from "../styles/work-handoff.css" with { type: "text" };
import { TaskWorkspace } from "./task-workspace.tsx";

interface BoardProps {
	routeKey: string | undefined;
	rail?: { current: string; close?(then: () => void): void };
	/** Set by the shell that keeps the board mounted: the list and what is open from it are two panes of it. */
	steady?: {
		/** The list is in view. */
		index: boolean;
		/** What is open from the list is in view. */
		detail: boolean;
		/** The address is one of the board's; else it holds the last one it had. */
		open: boolean;
		/** The room that is open beside the list. */
		room: string | undefined;
		/** Names the page the address shows. */
		place: string;
		/** A new task's form stands in the detail's place. */
		forming(open: boolean): void;
	};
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

function OwnerBoard({
	owner,
	routeKey,
	rail,
	steady,
}: BoardProps & { owner: string }) {
	installStyle("task-board", css);
	installTaskWorkspaceStyle();
	installWorkStyle();
	installStyle("work-handoff", handoffCss);
	const phone = useMedia("(max-width: 1023px)");
	const config = useConfig();
	const mainLabel = useSelector((state) => {
		if (config.app?.legacyNavigation) return t("Back");
		return listedCoordinatorName(state) || t("Back");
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
		steady && openListing,
	);
	const { book, task, history, selection, denied, grant, cause } = data;
	const pages = useWorkPages(data, !!steady);
	const supported = useTaskReturn(
		data,
		campaign,
		segment,
		!!rail || steady?.open === false,
	);
	const { sheet, setSheet, blank, close, latest } = useTaskSheet(
		routeKey,
		phone,
		rail ? "rail" : steady?.forming,
	);
	const flow = sheet?.mode === "new" ? sheet.flow : undefined;
	const writes = useTaskWrites(data, routeKey, sheet);
	const standing = useStandingProposal(
		data,
		routeKey,
		!rail &&
			!sheet &&
			(!campaign || !!campaign.conversationId) &&
			!(history && "error" in history),
	);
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
				return blank();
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
						promoted: input.kind === "menu" ? input.promoted : undefined,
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
			!steady &&
			!sheet &&
			!denied &&
			!data.checking &&
			!!(task || segment),
	);
	const leave =
		rail?.close ?? (switcher.enabled ? switcher.drawer.close : undefined);
	const go = (then: () => void) => (leave ? leave(then) : then());
	const home = () =>
		go(() => {
			if (!rail || visit?.source.pane !== "" || visit.shared)
				return navigate("");
			if (!phone)
				onScreen("[data-primary] .composer textarea")?.focus({
					preventScroll: true,
				});
		});
	function open(key: string) {
		if (rail || key !== routeKey || steady?.open === false)
			return go(() => navigate("tasks", key));
		if (switcher.enabled) switcher.drawer.close();
		// Picking a restored result may not change the URL. Retry the denied
		// detail itself without remounting a readable conversation or its draft.
		if (segment) {
			if (memory?.board.unavailable.has(segmentKey(segment)))
				retrySegment((n) => n + 1);
		} else if (!data.detail) data.recheck();
		else if (history && "error" in history) data.refresh();
	}
	if (data.denied) {
		const refused = (
			<div className="page">
				<p role="alert">{t("Task unavailable.")}</p>
				<button type="button" onClick={home}>
					{t("Back")}
				</button>
			</div>
		);
		return steady ? (
			<BoardPanes {...steady} phone={phone} list={refused} open={refused} />
		) : (
			refused
		);
	}
	const error = data.failed ? t("Could not load tasks.") : writes.error;
	const selected = segment
		? segmentKey(segment)
		: task
			? `task:${task.id}`
			: undefined;
	const create = () => {
		if (!rail && steady?.open !== false)
			return go(() => action({ kind: "blank" }));
		go(() => {
			if (memory) memory.board.create = true;
			navigate("tasks");
		});
	};
	const index = book && !steady && (
		<WorkIndex
			pages={pages}
			leave={go}
			requests={standing?.rows}
			views={workspaceTasks(
				{ ...book, tasks: pages.tasks },
				data.cards,
				undefined,
				config.timeZone,
				writes.busy,
			).map((task) => taskView(task, "manager"))}
			phone={phone}
			currentRoom={rail?.current}
			selected={selected}
			mainLabel={mainLabel}
			open={open}
			home={home}
			retry={() => {
				pages.refresh();
				data.refresh();
			}}
			create={create}
		/>
	);
	if (rail)
		return (
			<WorkRail phone={phone} error={error} refresh={data.refresh} leave={go}>
				{!data.checking && index}
			</WorkRail>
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
				if (latest.current !== sheet) return;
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
			!!steady,
		);
	const supportsStanding = !!book?.standing;
	const common = task && { task, grant, cause, action, supportsStanding };
	const campaigns = book?.campaigns && !data.failed && common;
	const closed = campaigns &&
		history &&
		"messages" in history &&
		history.campaignClosed && {
			...campaigns,
			cid: history.conversationId,
			retry: data.refresh,
		};
	const campaignPane = campaign && (
		<CampaignPane
			routeKey={routeKey}
			link={campaign}
			campaigns={(supported && campaigns) || undefined}
			standing={standing}
			history={history}
			retry={data.refresh}
			tasks={tasks}
			missing={data.failed || !book?.campaigns || !!data.detail}
			back={() => action({ kind: "back" })}
		/>
	);
	const overview = common && {
		...common,
		campaigns: !!book?.campaigns,
		failed: data.failed,
		proposal: standing,
	};
	const editor = overview && (data.standingOverview || data.draftOverview) && (
		<OverviewRoute
			key={overview.task.id}
			{...overview}
			standing={data.standingOverview}
			retry={data.refresh}
			onMenu={() =>
				setSheet({ mode: "menu", original: overview.task, routeKey })
			}
		/>
	);
	const handoff = book && {
		rules: book.rules,
		cards: data.cards,
		directory: book.directory,
		writes,
		phone,
		todos: book.todos === true,
	};
	const detail = (
		<>
			{!grant.connected ? (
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
						<HandoffContext.Provider value={handoff}>
							<TaskWorkspace
								index={index || undefined}
								alone={!!steady}
								tabs={overview && <TaskTop {...overview} />}
								closedFooter={closed && <ClosedChoice {...closed} />}
								surface={switcher.enabled ? switcher.surface : undefined}
								segment={
									(!overlay && chooser) ||
									standingReview(standing) ||
									campaignPane ||
									editor ||
									(segment && (
										<WorkDetail
											key={JSON.stringify([routeKey, segmentRetry])}
											link={segment}
											grant={grant}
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
							{!steady && overlay && chooser}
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
								promoted={sheet.promoted}
								rules={book.rules}
								change={writes.change}
								onClose={close}
							/>
						))}
				</>
			)}
		</>
	);
	if (!steady) return detail;
	return (
		<BoardPanes
			{...steady}
			phone={phone}
			list={
				<>
					<TaskColumn
						data={data}
						running={writes.busy}
						place={steady.open ? boardPlace(routeKey) : steady.place}
						selected={steady.open ? selected : undefined}
						room={steady.room}
						open={open}
						create={create}
						retry={data.refresh}
					/>
					{handoff && (
						<HandoffContext.Provider value={handoff}>
							{overlay && chooser}
						</HandoffContext.Provider>
					)}
				</>
			}
			open={detail}
		/>
	);
}
