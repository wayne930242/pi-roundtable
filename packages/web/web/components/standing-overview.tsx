import {
	type ReactNode,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type {
	StandingScheduleReceipt,
	StandingView,
} from "../../src/api-types.ts";
import { when } from "../lib/format.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { UnderHead } from "../lib/page-tab.ts";
import {
	confirmedAssignment,
	useStandingOverview,
} from "../lib/standing-overview.ts";
import type { useStandingProposal } from "../lib/standing-proposal.ts";
import { canStart, targetOf } from "../lib/task-view.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { describeRecurrence } from "../pages/schedules.tsx";
import css from "../styles/standing-overview.css" with { type: "text" };
import { CampaignMenu } from "./campaign-head.tsx";
import {
	type CampaignProps,
	CampaignTabs,
	useKnight,
} from "./campaign-history.tsx";
import { HandoffEditor } from "./handoff-editor.tsx";
import { Icon } from "./icons.tsx";
import { StandingProposal } from "./standing-proposal.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { StandingBoard } from "./todo-board.tsx";
import { WebhookButton } from "./webhook-button.tsx";
import { WorkOrigin } from "./work-origin.tsx";

interface TabProps extends CampaignProps {
	campaigns: boolean;
	failed: boolean;
	proposal?: ReturnType<typeof useStandingProposal>;
}

export function OverviewTabs({ campaigns, proposal, ...props }: TabProps) {
	const todos = useHandoff()?.todos;
	const { task } = props;
	const history =
		campaigns && (!task.work || task.work.initial || task.sessions.length > 0);
	return (
		<>
			{history && (
				<CampaignTabs
					taskId={task.id}
					completed={props.failed ? undefined : props}
				/>
			)}
			{proposal && <StandingProposal model={proposal} />}
			{history && todos && !props.failed && <StandingBoard {...props} />}
		</>
	);
}

function Due({ at, zone }: { at: string; zone: string }) {
	return (
		<time dateTime={at}>{t("next {when}", { when: when(at, zone) })}</time>
	);
}

function Timings({
	view,
	manage,
	busy,
	change,
}: {
	view: StandingView;
	manage: boolean;
	busy: boolean;
	change(slot: number, action: StandingScheduleReceipt["action"]): void;
}) {
	const { schedules, nextRun, settings } = view;
	const panel = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		if (manage) panel.current?.scrollIntoView?.({ block: "nearest" });
	}, [manage]);
	return (
		<section
			ref={panel}
			className="standing-panel standing-timings"
			aria-label={t("Schedules")}
		>
			<header>
				<Icon name="schedules" size={18} />
				<strong>
					{nextRun
						? plural(schedules.length, "{count} schedule", "{count} schedules")
						: t("No next run")}
				</strong>
				<small>{settings.timeZone}</small>
				{nextRun && <Due at={nextRun} zone={settings.timeZone} />}
			</header>
			{!nextRun && (
				<p>{t("The standing task and its to-do board stay here.")}</p>
			)}
			{schedules.map(
				({
					slot,
					recurrence,
					paused,
					nextRun: due,
					timeZone,
					campaignNumber,
				}) => (
					<div key={slot} data-slot={slot} className="standing-slot">
						<span>{describeRecurrence(recurrence)}</span>
						{due ? (
							<Due at={due} zone={timeZone} />
						) : (
							<small>
								{campaignNumber !== undefined
									? t("Ran · Campaign {number}", { number: campaignNumber })
									: paused
										? t("Paused")
										: t("No next run")}
							</small>
						)}
						{manage && (
							<div className="standing-controls">
								{due && (
									<button
										type="button"
										disabled={busy}
										className="secondary"
										onClick={() => change(slot, "pause")}
									>
										{t("Pause")}
									</button>
								)}
								<button
									type="button"
									className="secondary"
									disabled={busy}
									onClick={() => change(slot, "remove")}
								>
									{t("Remove")}
								</button>
							</div>
						)}
					</div>
				),
			)}
		</section>
	);
}

interface Props extends TabProps {
	/** What else is told of the task, under all this. */
	children?: ReactNode;
	retry(): void;
	onMenu(): void;
}

function Draft(props: Props & { close(): void }) {
	return (
		<HandoffEditor
			original={props.task}
			onClose={props.close}
			onMenu={props.onMenu}
			tabs={<OverviewTabs {...props} />}
		/>
	);
}

export function OverviewRoute(props: Props & { standing: boolean }) {
	return props.standing ? (
		<StandingOverview {...props} />
	) : (
		<Draft {...props} close={() => props.action({ kind: "back" })} />
	);
}

export function StandingOverview(props: Props) {
	installStyle("standing-overview", css);
	const { task, grant, cause, action, campaigns, retry } = props;
	const { id, version, assignmentVersion } = task;
	const context = useHandoff();
	const under = useContext(UnderHead);
	const knight = useKnight(task.assignee);
	const board = useWorkVisit()?.memory.board;
	const { view, total, failed, refresh } = useStandingOverview(
		task,
		grant,
		cause,
		campaigns,
	);
	const [manage, setManage] = useState(false);
	const [editor, edit] = useState(false);
	const content = useRef<HTMLDivElement>(null);
	const visible = useRef(false);
	useLayoutEffect(() => {
		visible.current = true;
		return () => {
			visible.current = false;
		};
	}, []);
	const position = `standing:${id}`;
	const ready = !!view && !editor;
	useLayoutEffect(() => {
		const box = content.current;
		if (!ready || !board || !box) return;
		box.scrollTop = board.position.get(position) ?? 0;
		return () => {
			board.position.set(position, box.scrollTop);
		};
	}, [board, position, ready]);
	if (!context) return null;
	const { phone, writes, todos } = context;
	const back = () => action({ kind: "back" });
	const first = !!task.work && !task.work.initial;
	if (editor && first && task.status === "open" && !props.failed)
		return <Draft {...props} close={() => edit(false)} />;
	const unavailable = props.failed || failed;
	const current = unavailable ? undefined : view;
	const changed = !!current && !confirmedAssignment(task, current);
	const offerStart =
		first || (knight.assignable && (task.work ? !changed : canStart(task)));
	const controls = current && writes.standing;
	const busy = ["opening", "prepare", "task", "schedule"].some((kind) =>
		writes.busy.has(`${kind}:${id}`),
	);
	const gesture = JSON.stringify([
		grant.connects,
		version,
		assignmentVersion,
		task.assignee,
		current?.settings.id,
		current?.schedules,
		total,
	]);
	const title = task.title.trim() || t("Untitled task");
	const heading = (
		<div className="task-heading">
			<TaskPortrait agent={knight} size={phone ? 32 : 60} />
			<div>
				<h2>{title}</h2>
				<span>
					{knight.name} · {t("Standing task")}
					{!phone &&
						total !== undefined &&
						` · ${plural(total, "{count} campaign", "{count} campaigns")}`}
				</span>
			</div>
			<div className="task-next">
				<WebhookButton view={{ task, title }} />
			</div>
		</div>
	);
	const start = () => {
		if (!controls || !grant.active() || busy) return;
		if (first) edit(true);
		else if (task.work) void controls.repeat(() => visible.current);
		else action({ kind: "start", taskId: id, assignmentVersion });
	};
	return (
		<section className="task-detail standing-overview">
			{!under && (
				<header className="task-toolbar">
					{phone && (
						<>
							<button
								type="button"
								className="task-return"
								aria-label={t("Back to task board")}
								onClick={back}
							>
								<Icon name="back" />
							</button>
							{heading}
						</>
					)}
					<CampaignMenu {...props} />
				</header>
			)}
			<div className="task-content" ref={content}>
				{!phone && !under && heading}
				{campaigns && (
					<CampaignTabs
						taskId={id}
						count={total}
						completed={props.failed ? undefined : props}
					/>
				)}
				{unavailable ? (
					<p role="alert">
						{t("Schedules unavailable.")}{" "}
						<button type="button" className="link-button" onClick={retry}>
							{t("Try again")}
						</button>
					</p>
				) : !current ? (
					<p role="status">{t("Loading…")}</p>
				) : (
					<>
						{!phone && <Brief view={current} />}
						<Timings
							key={gesture}
							view={current}
							manage={manage && !!controls}
							busy={busy}
							change={async (slot, action) => {
								if (!controls || busy) return;
								await controls.change(current.settings.id, slot, action);
								if (visible.current && grant.active()) refresh();
							}}
						/>
					</>
				)}
				{todos && !props.failed && <StandingBoard {...props} />}
				{current && !current.nextRun && (
					<p>
						{t(
							"To-dos, assignments and progress are kept. No schedule is added and no knight is woken automatically.",
						)}
					</p>
				)}
				{phone && current && <Brief view={current} />}
				{task.work?.source && <WorkOrigin source={task.work.source} />}
				{current &&
					!task.work &&
					(task.description !== current.settings.document || task.handoff) && (
						<section className="standing-panel">
							<strong>{t("Current handoff for manual starts")}</strong>
							<p>{task.description}</p>
							<p>{task.handoff}</p>
						</section>
					)}
				{changed && <p>{t("The assignment changed after confirmation.")}</p>}
				{!under && task.sessions.length > 0 && (
					<details className="standing-chats">
						<summary>{t("Conversations")}</summary>
						{task.sessions.map((session, i) => (
							<button
								type="button"
								className="link-button"
								key={session.conversationId}
								onClick={() =>
									action({ kind: "switch", selection: targetOf(session) })
								}
							>
								{t("Conversation {number}", { number: i + 1 })}
							</button>
						))}
					</details>
				)}
				{writes.activeStops.map(({ key, lock, number, stop }) => (
					<div className="standing-running" key={key}>
						{t("Conversation {number}", { number })}
						<button
							className="task-stop"
							type="button"
							disabled={writes.busy.has(lock)}
							onClick={stop}
						>
							{t("Stop")}
						</button>
					</div>
				))}
				{props.children}
			</div>
			{current && controls && (
				<footer className="standing-footer">
					<small>
						<Icon name="moon" size={16} />
						{task.assignee && !knight.assignable
							? t("Assign another knight before starting a new campaign.")
							: first
								? t("Review the handoff before the first manual start.")
								: t(
										"Viewing does not wake the knight. A manual start opens a new campaign.",
									)}
					</small>
					{!!current.schedules.length && (
						<button
							type="button"
							className="secondary"
							aria-expanded={manage}
							onClick={() => setManage(!manage)}
						>
							{manage ? t("Done") : t("Manage schedules")}
						</button>
					)}
					{offerStart && (first || !under) && (
						<button
							key={gesture}
							type="button"
							className={current.nextRun ? "secondary" : undefined}
							disabled={busy}
							onClick={start}
						>
							{first && task.assignee && !knight.assignable
								? t("Edit task")
								: current.nextRun
									? t("Start a campaign")
									: t("Continue manually")}
						</button>
					)}
				</footer>
			)}
		</section>
	);
}

function Brief({ view }: { view: StandingView }) {
	const phone = useHandoff()?.phone;
	return (
		<details className="standing-panel standing-brief" open={!phone}>
			<summary>
				<Icon name="notes" size={18} />
				<strong>{t("Long-term duties")}</strong>
				<Icon name="chevron" size={16} />
			</summary>
			<p>{view.settings.document}</p>
		</details>
	);
}
