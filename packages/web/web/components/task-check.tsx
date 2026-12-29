import { type ReactNode, useState, useSyncExternalStore } from "react";
import type { TaskCheckView, TaskSummaryView } from "../../src/api-types.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { translate as t } from "../lib/messages.ts";
import type { useStandingProposal } from "../lib/standing-proposal.ts";
import { failureOf, useCoordinatorName } from "../lib/task-check.ts";
import { titleOf } from "../lib/task-creates.ts";
import { type HandoffFields, useHandoff } from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import css from "../styles/task-check.css" with { type: "text" };
import { useKnight } from "./campaign-history.tsx";
import { Suggestion, times } from "./check-suggestion.tsx";
import { Select, TextArea, TextField } from "./fields.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { StandingProposal } from "./standing-proposal.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { TaskNotes } from "./task-notes.tsx";

function State({
	icon,
	title,
	text,
	children,
}: {
	icon: IconName;
	title: string;
	text: string;
	children: ReactNode;
}) {
	return (
		<section className="check-state" role="status">
			<Icon name={icon} size={20} />
			<div>
				<strong>{title}</strong>
				<p>{text}</p>
				<div className="check-acts">{children}</div>
			</div>
		</section>
	);
}

/** What the owner asked for, as he sent it. */
function Asked({
	task,
	check,
}: {
	task: TaskSummaryView;
	check: TaskCheckView;
}) {
	const coordinator = useCoordinatorName();
	const knight = useKnight(task.assignee);
	return (
		<dl className="check-asked">
			<dt>{t("What is to be done")}</dt>
			<dd>{task.description || task.title}</dd>
			<dt>{t("Who takes it")}</dt>
			<dd>
				{task.assignee
					? knight.name
					: t("Let {name} suggest", { name: coordinator })}
			</dd>
			{check.schedules && (
				<>
					<dt>{t("Schedules")}</dt>
					<dd>{times(check.schedules)}</dd>
				</>
			)}
		</dl>
	);
}

/** The findings on a one-off task, the handoff to edit, and whether it runs now. */
function Decide({
	task,
	check,
	review,
}: {
	task: TaskSummaryView;
	check: TaskCheckView;
	review: NonNullable<TaskCheckView["review"]>;
}) {
	const context = useHandoff();
	const board = useWorkVisit()?.memory.board;
	const coordinator = useKnight(review.agent);
	const key = `check:${check.id}:${check.version}`;
	const first: HandoffFields = {
		version: review.taskVersion,
		title: task.title || titleOf(task.description),
		document: review.document,
		assignee: task.assignee ?? review.assignee ?? null,
		references: [],
		delivery: "",
	};
	const [own, setOwn] = useState(first);
	const held = useSyncExternalStore(board?.changed.subscribe ?? never, () =>
		board?.handoffs.get(key),
	);
	const form = held ?? own;
	const [problem, report] = useState<string>();
	const knight = useKnight(form.assignee);
	if (!context) return null;
	const { rules, writes } = context;
	const busy =
		writes.busy.has(`task:${task.id}`) || writes.busy.has(`opening:${task.id}`);
	const stale = form.version !== task.version;
	const missing = !!form.assignee && !knight.assignable;
	function edit(next: Partial<HandoffFields>) {
		if (busy) return;
		report(undefined);
		setOwn({ ...form, ...next });
		if (!board) return;
		board.handoffs.set(key, { ...form, ...next });
		board.changed.emit();
	}
	async function confirm(run: boolean) {
		if (busy || stale) return;
		if (!form.document.trim())
			return report(t("Write what the knight is to do."));
		if (missing || (run && !form.assignee))
			return report(t("Choose a knight to start with."));
		report(undefined);
		const saved = await writes.check.confirm(
			{
				version: check.version,
				taskVersion: task.version,
				title: form.title,
				document: form.document,
				assignee: form.assignee,
			},
			run,
			() =>
				report(
					t(
						"The suggested knight was replaced by another knight with the same name. Choose a different knight.",
					),
				),
		);
		if (!saved || !board) return;
		board.handoffs.delete(key);
		board.changed.emit();
	}
	const other =
		review.assignee !== undefined && review.assignee !== form.assignee
			? review.assignee
			: undefined;
	return (
		<>
			<section className="check-found">
				<h3>{t("Duplicate check by {name}", { name: coordinator.name })}</h3>
				<p className="check-text">{review.duplicateCheck}</p>
			</section>
			<Suggestion
				reason={check.reason}
				knight={other}
				schedules={undefined}
				use={() => edit({ assignee: review.assignee ?? null })}
			/>
			{stale && (
				<div role="alert">
					{t(
						"The task changed after this draft. Check the current handoff before using it.",
					)}
					<p className="check-text">{task.description || task.title}</p>
					<button
						type="button"
						className="secondary"
						disabled={busy}
						onClick={() => edit({ version: task.version })}
					>
						{t("Use current version")}
					</button>
				</div>
			)}
			<fieldset className="check-form" disabled={busy || stale}>
				<label>
					{t("Task title")}
					<TextField
						name="title"
						autoComplete="off"
						value={form.title}
						onChange={(event) => edit({ title: event.currentTarget.value })}
					/>
				</label>
				<label>
					{t("Handoff document (editable)")}
					<TextArea
						name="document"
						rows={8}
						value={form.document}
						onChange={(event) => edit({ document: event.currentTarget.value })}
					/>
				</label>
				<label>
					{t("Assign to")}
					<span className="handoff-recipient">
						<TaskPortrait
							agent={
								form.assignee
									? { name: form.assignee, spec: knight.spec }
									: null
							}
							size={30}
						/>
						<Select
							name="assignee"
							value={form.assignee ?? ""}
							onChange={(event) =>
								edit({ assignee: event.currentTarget.value || null })
							}
						>
							<option value="">{t("Nobody yet")}</option>
							{missing && (
								<option value={form.assignee ?? ""} disabled>
									{form.assignee}
								</option>
							)}
							{rules.map((rule) => (
								<option key={rule.name} value={rule.name}>
									{rule.displayName || rule.name}
								</option>
							))}
						</Select>
					</span>
				</label>
			</fieldset>
			<section className="check-ask">
				<h3>{t("Run it now?")}</h3>
				{problem && <p role="alert">{problem}</p>}
				<div className="check-acts">
					<button
						type="button"
						disabled={busy || stale}
						onClick={() => void confirm(true)}
					>
						{t("Run it now")}
					</button>
					<button
						type="button"
						className="secondary"
						disabled={busy || stale}
						onClick={() => void confirm(false)}
					>
						{t("Keep for later")}
					</button>
					<button
						type="button"
						className="link-button"
						disabled={busy}
						onClick={() => void writes.check.cancel()}
					>
						{t("Cancel this task")}
					</button>
				</div>
			</section>
		</>
	);
}
const never = () => () => undefined;

/** A task made with a check, from the moment it was sent until the owner has decided it. */
export function TaskCheck({
	task,
	check,
	standing,
}: {
	task: TaskSummaryView;
	check: TaskCheckView;
	standing: ReturnType<typeof useStandingProposal>;
}) {
	installStyle("task-check", css);
	const writes = useHandoff()?.writes;
	const coordinator = useCoordinatorName();
	const request = standing?.rows?.find((row) => row.id === check.request);
	const busy = !writes || writes.busy.has(`task:${task.id}`);
	// A standing request is dropped where it is kept, and its task goes with it.
	const drop = check.request
		? request && (() => standing?.state.submit({ action: "cancel", request }))
		: () => void writes?.check.cancel();
	const cancel = (
		<button
			type="button"
			className="secondary"
			disabled={busy || !drop || standing?.state.busy}
			onClick={drop}
		>
			{t("Cancel this task")}
		</button>
	);
	const { state, review } = check;
	return (
		<div className="task-content task-check">
			<TaskNotes task={task.id} made={task.createdAt} />
			{state === "checking" ? (
				<State
					icon="moon"
					title={t("{name} is looking at it", { name: coordinator })}
					text={t(
						"It looks for duplicates and drafts the handoff. You can leave this page; no knight starts until you confirm.",
					)}
				>
					{cancel}
				</State>
			) : state === "failed" ? (
				<State
					icon="reset"
					title={t("The check did not finish")}
					text={failureOf(check, coordinator)}
				>
					<button
						type="button"
						disabled={busy}
						onClick={() => void writes?.check.retry()}
					>
						{t("Try again")}
					</button>
					{cancel}
				</State>
			) : check.request ? (
				standing && <StandingProposal model={standing} closed />
			) : review ? (
				<Decide
					key={`${check.id}:${check.version}`}
					task={task}
					check={check}
					review={review}
				/>
			) : (
				<p role="status">{t("Loading…")}</p>
			)}
			{state !== "reviewed" && <Asked task={task} check={check} />}
		</div>
	);
}
