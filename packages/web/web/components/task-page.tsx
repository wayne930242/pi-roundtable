import { lazy, type ReactNode, Suspense, useRef, useState } from "react";
import { useSelector } from "../lib/app-store.ts";
import type { useBoard } from "../lib/board-state.ts";
import { useCampaignStart } from "../lib/campaign-start.ts";
import { useConfig } from "../lib/config.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { usePageBack } from "../lib/page-back.ts";
import {
	type PageAct,
	type PageState,
	usePageState,
} from "../lib/page-state.ts";
import { type PageTab, tabKey, UnderHead } from "../lib/page-tab.ts";
import { navigate } from "../lib/router.ts";
import { useFocusBack, useSheetAt } from "../lib/sheet-at.ts";
import { targetKey, targetOf } from "../lib/task-view.ts";
import { useTaskConsent } from "../lib/vault-live.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { CompletedCount } from "./campaign-history.tsx";
import type { SchedulesEntry } from "./entry-schedules.tsx";
import type { Branch } from "./handoff-editor.tsx";
import { Icon } from "./icons.tsx";
import { PageLead } from "./page-lead.tsx";
import { Sheet } from "./sheet.tsx";
import { TaskAbout } from "./task-about.tsx";
import { ConversationList } from "./task-chats.tsx";
import { useTaskDrafts } from "./task-composer.tsx";
import { TaskMenu } from "./task-menu.tsx";
import { TaskTalk } from "./task-talk.tsx";
import { WebhookButton } from "./webhook-button.tsx";
import { picked, useBranch } from "./work-branch.tsx";

const EntrySchedules = lazy(() => import("./entry-schedules.tsx"));

type Board = ReturnType<typeof useBoard>;

const actLabel = (act: PageAct): string => {
	switch (act) {
		case "stop":
			return t("Stop");
		case "assign":
			return t("Assign knight");
		case "start":
			return t("Start");
		case "campaign":
			return t("Start a campaign");
		case "complete":
			return t("Complete");
		case "reopen":
			return t("Reopen");
	}
};

/** The one step that fits how the task stands now. */
function ActButton({
	board,
	state,
	handoff,
}: {
	board: Board;
	state: PageState;
	/** Opens the handoff that was never sent, on the overview. */
	handoff(): void;
}) {
	const { act, chat, past, summary, sure } = state;
	const { writes, action } = board;
	const campaign = useCampaignStart(board, state, handoff);
	if (!act) return null;
	const { id, version, assignmentVersion } = summary;
	const target = chat && !past ? targetOf(chat) : undefined;
	const busy = ["opening", "prepare", "task", "schedule"].some((kind) =>
		writes.busy.has(`${kind}:${id}`),
	);
	const run = () => {
		switch (act) {
			case "stop":
				return target && action({ kind: "stop", target });
			case "assign":
			case "start":
				if (state.campaign) return campaign.run();
				return action({
					kind: act,
					taskId: id,
					assignmentVersion,
					...(target && { target }),
				});
			case "campaign":
				return campaign.run();
			case "complete":
			case "reopen":
				return void writes.change({ version, change: { kind: act } });
		}
	};
	return (
		<button
			// Another step in the same place is another button, so a press begun on one never lands on the next.
			key={JSON.stringify([act, version, writes.stopKey])}
			type="button"
			className="lead-act secondary"
			disabled={
				!sure ||
				(act === "stop"
					? !!target && writes.busy.has(`stop:${targetKey(target)}`)
					: busy || (act === "campaign" && !campaign.ready))
			}
			onClick={run}
		>
			{actLabel(act)}
		</button>
	);
}

/** Names the open conversation of a task that has several, and opens another. */
function Switch({ board, state }: { board: Board; state: PageState }) {
	const [open, setOpen] = useSheetAt(board.address);
	const { view, chat } = state;
	const count = view.current.length + view.previous.length;
	if (!chat || count < 2) return null;
	const pick: Board["action"] = (action) => {
		setOpen(false);
		board.action(action);
	};
	return (
		<>
			<button
				type="button"
				className="page-switch"
				aria-haspopup="dialog"
				title={plural(count, "{count} conversation", "{count} conversations")}
				onClick={() => setOpen(true)}
			>
				{chat.title}
				<Icon name="chevron" size={14} />
			</button>
			{open && (
				<Sheet title={t("Conversations")} open onClose={() => setOpen(false)}>
					<div className="task-workspace page-chats">
						<ConversationList
							chats={view.current}
							selected={chat}
							previous={false}
							onAction={pick}
						/>
						<ConversationList
							chats={view.previous}
							selected={chat}
							previous
							onAction={pick}
						/>
					</div>
				</Sheet>
			)}
		</>
	);
}

function Tabs({
	board,
	state,
	tab,
}: {
	board: Board;
	state: PageState;
	tab: PageTab;
}) {
	const todos = useHandoff()?.todos;
	const { data } = board;
	const { summary } = state;
	const records =
		!!data.book?.campaigns &&
		(!summary.work || !!summary.work.initial || summary.sessions.length > 0);
	const item = (id: PageTab, label: string, count?: ReactNode) => (
		<button
			type="button"
			aria-current={tab === id ? "page" : undefined}
			onClick={() => {
				if (tab !== id) navigate("tasks", tabKey(id, summary.id));
			}}
		>
			{label}
			{count && <> {count}</>}
		</button>
	);
	return (
		<nav className="page-tabs" aria-label={t("Parts of this task")}>
			{item("talk", t("Conversation"))}
			{item("about", t("Task overview"))}
			{records && item("campaigns", t("Campaigns"))}
			{records &&
				todos &&
				item(
					"completed",
					t("Completed"),
					data.task && !data.failed && (
						<CompletedCount
							taskId={summary.id}
							grant={data.grant}
							cause={data.cause}
						/>
					),
				)}
		</nav>
	);
}

/** A task opened from the column: its head, and under it the conversation or one of the other tabs. */
export function TaskPage({
	board,
	tab,
	children,
}: {
	board: Board;
	tab: PageTab;
	/** The campaigns or the finished to-dos, which draw themselves. */
	children?: ReactNode;
}) {
	const { data, writes, phone } = board;
	const { panes } = useConfig();
	const connects = useSelector((app) => app.connects);
	const state = usePageState(board);
	const consent = useTaskConsent(state?.view.task.id);
	const back = usePageBack();
	const draft = useTaskDrafts(writes.onSend, writes.onFirst);
	// The page stays drawn under the list on the way back, and its menu does not.
	const [menu, setMenu] = useSheetAt(board.address);
	const [schedules, setSchedules] = useState<SchedulesEntry>();
	const [raw, setRaw] = useState(false);
	const [handoff, setHandoff] = useState(false);
	const page = useRef<HTMLElement>(null);
	const menuButton = useRef<HTMLButtonElement>(null);
	useFocusBack(menuButton, menu);
	const webhooks = useRef<() => void>(null);
	const taken = useRef<Branch["selection"]>(undefined);
	const chat = state?.chat;
	const messages = state?.said?.messages ?? [];
	const branch = useBranch({
		source: {
			kind: "task",
			taskId: chat?.taskId ?? "",
			conversationId: chat?.conversationId ?? "",
		},
		title: state?.view.title ?? "",
		draftKey: chat ? targetKey(chat) : "",
		messages: state?.said?.messages,
		partial: data.talk?.earlier,
	});
	if (!state)
		return (
			<section className="task-detail task-page">
				<PageLead
					back={phone ? back : undefined}
					agent={null}
					title={
						data.failed || data.missing || data.glance
							? t("Task unavailable.")
							: t("Loading…")
					}
					note=""
				/>
			</section>
		);
	const { view } = state;
	return (
		<section
			ref={page}
			className="task-detail task-page"
			data-primary=""
			aria-label={view.title}
		>
			<PageLead
				back={phone ? back : undefined}
				agent={view.task.assignee}
				title={view.title}
				who={view.task.assignee?.name}
				note={consent ? t("Waiting for your consent") : state.note}
				menu={{
					ref: menuButton,
					hold: (button) => {
						taken.current = picked(button, messages);
					},
					open: () => setMenu(true),
				}}
			>
				{panes.includes("schedules") && (
					<Suspense fallback={null}>
						<EntrySchedules
							key={connects}
							task={view.task.id}
							address={board.address}
							offer={phone ? setSchedules : undefined}
						/>
					</Suspense>
				)}
				<ActButton
					board={board}
					state={state}
					handoff={() => setHandoff(true)}
				/>
			</PageLead>
			<div className="page-bar">
				<Tabs board={board} state={state} tab={tab} />
				{tab === "talk" && <Switch board={board} state={state} />}
			</div>
			<UnderHead.Provider value={true}>
				{tab === "talk" ? (
					<TaskTalk
						board={board}
						state={state}
						draft={draft}
						raw={raw}
						goOn={() =>
							page.current
								?.querySelector<HTMLElement>(".composer textarea")
								?.focus({ preventScroll: true })
						}
					/>
				) : tab === "about" ? (
					<TaskAbout
						board={board}
						state={state}
						handoff={handoff}
						setHandoff={setHandoff}
					/>
				) : (
					children
				)}
			</UnderHead.Provider>
			{menu && (
				<TaskMenu
					board={board}
					state={state}
					close={() => setMenu(false)}
					handoff={() => setHandoff(true)}
					webhooks={webhooks}
					schedules={schedules}
					raw={
						tab === "talk" && messages.length
							? { on: raw, toggle: () => setRaw(!raw) }
							: undefined
					}
					branch={
						tab === "talk" && branch && state.said && state.sure
							? () => branch.open(taken.current)
							: undefined
					}
				/>
			)}
			{board.address !== undefined && state.said && branch?.form}
			{state.sure && (
				<WebhookButton
					view={{ task: view.task, title: view.title }}
					trigger={webhooks}
					phone
					menu={menuButton.current}
				/>
			)}
		</section>
	);
}
