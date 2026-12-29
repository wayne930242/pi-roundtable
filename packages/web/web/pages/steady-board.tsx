import { useCallback, useState } from "react";
import { BoardPanes } from "../components/board-panes.tsx";
import { CampaignPane } from "../components/campaign-pane.tsx";
import { KnightTalk } from "../components/knight-talk.tsx";
import { NewTalk } from "../components/new-talk.tsx";
import { NewTaskSheet } from "../components/new-task.tsx";
import { SendNotes } from "../components/send-note.tsx";
import { standingReview } from "../components/standing-proposal.tsx";
import { Loading } from "../components/states.tsx";
import { TaskActions } from "../components/task-actions.tsx";
import { boardPlace, TaskColumn } from "../components/task-column.tsx";
import { TaskPage } from "../components/task-page.tsx";
import { TaskWarning } from "../components/task-warning.tsx";
import { NewTask, type NewWork } from "../components/work-new.tsx";
import { useBoard } from "../lib/board-state.ts";
import { useConfig } from "../lib/config.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { translate as t } from "../lib/messages.ts";
import { tabOf } from "../lib/page-tab.ts";
import { installPrimaryStyle } from "../lib/primary-style.ts";
import { navigate } from "../lib/router.ts";
import { workspaceTasks } from "../lib/task-board-model.ts";
import { HandoffContext } from "../lib/work-handoff.ts";
import { segmentKey } from "../lib/work-segment.ts";
import css from "../styles/task-page.css" with { type: "text" };

/** What the shell that keeps the board mounted says of it: the list and what is open from it are two panes. */
export interface SteadyBoardProps {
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
}

export function SteadyBoard({
	owner,
	address,
	steady,
}: {
	owner: string;
	address: string | undefined;
	steady: SteadyBoardProps;
}) {
	installPrimaryStyle();
	installStyle("task-page", css);
	const { timeZone } = useConfig();
	const board = useBoard({ owner, routeKey: address, steady });
	const [noted, setNoted] = useState<string>();
	const { settleError } = board.writes;
	const tell = useCallback(
		(lock: string | undefined, over?: string) => {
			setNoted(lock);
			if (over) settleError(over);
		},
		[settleError],
	);
	const { data, writes, standing, sheet, setSheet, close, latest } = board;
	const { phone, memory, campaign, segment, supported, action, flow } = board;
	const { book, task, history, grant, cause } = data;
	if (data.denied) {
		const refused = (
			<div className="page">
				<p role="alert">{t("Task unavailable.")}</p>
				<button type="button" onClick={() => navigate("")}>
					{t("Back")}
				</button>
			</div>
		);
		return (
			<BoardPanes {...steady} phone={phone} list={refused} open={refused} />
		);
	}

	// ── A new task: the sheet over the list, or what it opened in the detail's place ──
	const panel =
		sheet?.mode === "new" && sheet.routeKey === address
			? sheet.panel
			: undefined;
	const show = (next: NewWork, resume = flow) => {
		if (resume)
			setSheet({ mode: "new", flow: resume, panel: next, routeKey: address });
	};
	const leave = () => {
		// A dismissal animation can finish after the person moved to another form.
		if (latest.current !== sheet || !flow) return;
		if (panel?.kind === "handoff") memory?.board.handoffs.delete(flow);
		else if (panel?.kind === "direct")
			memory?.board.drafts.delete(JSON.stringify([flow, 0]));
		close();
	};
	const form = flow && panel && panel.kind !== "choose" && (
		<div
			className="task-workspace"
			data-alone=""
			data-phone={phone || undefined}
		>
			{panel.kind === "direct" ? (
				<NewTalk
					key={flow}
					flow={flow}
					assignee={panel.assignee}
					close={() => show({ kind: "choose" })}
				/>
			) : (
				<NewTask
					key={flow}
					flow={flow}
					panel={panel}
					show={show}
					close={leave}
				/>
			)}
		</div>
	);

	// ── What is open from the list ──
	const tab = tabOf(board.about || undefined, campaign);
	const common = task && {
		task,
		grant,
		cause,
		action,
		supportsStanding: !!book?.standing,
	};
	const records = campaign && (
		<CampaignPane
			routeKey={board.routeKey}
			link={campaign}
			campaigns={
				(supported && book?.campaigns && !data.failed && common) || undefined
			}
			standing={standing}
			history={history}
			read={data.read}
			retry={data.refresh}
			tasks={
				book &&
				workspaceTasks(
					task ? { ...book, tasks: [task] } : book,
					data.cards,
					data.detail,
					timeZone,
					writes.busy,
					history,
					true,
				)
			}
			missing={data.failed || !book?.campaigns || !!data.detail}
			back={() => action({ kind: "back" })}
		/>
	);
	const page = segment ? (
		<KnightTalk
			key={JSON.stringify([board.routeKey, board.segmentRetry])}
			link={segment}
			grant={grant}
			phone={phone}
			address={address}
		/>
	) : board.routeKey === undefined ? null : tab ? (
		<TaskPage
			key={campaign?.taskId ?? board.about ?? data.glance?.id}
			board={board}
			tab={tab}
		>
			{records}
		</TaskPage>
	) : (
		records
	);
	const errors = data.failed
		? [t("Could not load tasks.")]
		: writes.errors(noted);
	const handoff = book && {
		rules: book.rules,
		cards: data.cards,
		directory: book.directory,
		writes,
		phone,
		todos: book.todos === true,
		checks: book.checks === true,
	};
	const selected = segment
		? segmentKey(segment)
		: data.glance && `task:${data.glance.id}`;
	function open(key: string) {
		// The page drawn last is still there. Picking its row reads what was refused of it once more.
		if (key === board.routeKey) {
			if (segment) {
				if (memory?.board.unavailable.has(segmentKey(segment)))
					board.retrySegment((n) => n + 1);
			} else if (!data.detail) data.recheck();
			else if (history && "error" in history) data.refresh();
		}
		if (key !== address || !steady.open) navigate("tasks", key);
	}
	function create() {
		if (steady.open) return action({ kind: "blank" });
		if (memory) memory.board.create = true;
		navigate("tasks");
	}
	return (
		<BoardPanes
			{...steady}
			phone={phone}
			list={
				<>
					<TaskColumn
						data={data}
						running={writes.busy}
						place={steady.open ? boardPlace(address) : steady.place}
						selected={
							steady.open && address !== undefined ? selected : undefined
						}
						room={steady.room}
						open={open}
						create={create}
						retry={data.refresh}
					/>
					{handoff && flow && panel?.kind === "choose" && (
						<HandoffContext.Provider value={handoff}>
							<NewTaskSheet
								key={flow}
								board={board}
								flow={flow}
								show={show}
								close={leave}
							/>
						</HandoffContext.Provider>
					)}
				</>
			}
			open={
				<>
					{!grant.connected ? (
						<p role="status">{t("Reconnecting…")}</p>
					) : (
						<TaskWarning
							lines={errors}
							refresh={() => {
								writes.clearError();
								data.refresh();
							}}
						/>
					)}
					{!handoff || !book || data.checking ? (
						(board.routeKey !== undefined || !book) && <Loading />
					) : (
						<HandoffContext.Provider value={handoff}>
							<SendNotes.Provider value={tell}>
								{form || (
									<div
										className="task-workspace"
										data-alone=""
										data-phone={phone || undefined}
									>
										{standingReview(standing) || page}
									</div>
								)}
							</SendNotes.Provider>
						</HandoffContext.Provider>
					)}
					{/* It hides itself, and keeps what was typed, while the person is checked again. */}
					{book && sheet && sheet.mode !== "new" && sheet.mode !== "create" && (
						<TaskActions
							key={`${sheet.original.id}:${sheet.mode}`}
							task={task ?? sheet.original}
							suspended={board.suspended}
							saving={writes.busy.has(`task:${sheet.original.id}`)}
							mainLabel={board.mainLabel}
							mode={sheet.mode}
							promoted={sheet.promoted}
							rules={book.rules}
							change={writes.change}
							onClose={close}
						/>
					)}
				</>
			}
		/>
	);
}
