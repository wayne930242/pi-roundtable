import {
	type ReactNode,
	useContext,
	useState,
	useSyncExternalStore,
} from "react";
import type {
	TaskSummaryView,
	TaskWorkInput,
	TaskWorkSource,
} from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { UnderHead } from "../lib/page-tab.ts";
import { fixedAssignee } from "../lib/task-board-model.ts";
import { useCoordinatorName } from "../lib/task-check.ts";
import {
	documentFields,
	documentOf,
	type HandoffFields,
	handoffHint,
	requested,
	useHandoff,
} from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { BranchStart, overPassage } from "./branch-start.tsx";
import { Select, TextArea, TextField } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { StandingReview } from "./standing-review.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { holdOpen } from "./task-rule-sheet.tsx";
import { WorkOrigin } from "./work-origin.tsx";

export interface Branch {
	key: string;
	forget?(): void;
	title: string;
	source: TaskWorkSource;
	selection?: TaskWorkInput["selection"];
	/** The passage it was opened with is in the conversation no more. */
	gone?: true;
}
function proof(
	source: TaskWorkSource,
	selection: TaskWorkInput["selection"],
): TaskWorkInput {
	if (!selection) return { source };
	const { message, text } = selection;
	if (source.kind === "task" && typeof message === "string")
		return { source, selection: { message, text } };
	if (source.kind !== "task" && typeof message === "number")
		return { source, selection: { message, text } };
	throw new Error("Mismatched selection");
}

type Props = { onClose(): void; onMenu?(): void; tabs?: ReactNode } & (
	| { flow: string; original?: never; branch?: never }
	| { flow?: never; original: TaskSummaryView; branch?: never }
	| { flow?: never; original?: never; branch: Branch }
);

export function HandoffEditor(props: Props) {
	const ctx = useHandoff();
	const board = useWorkVisit()?.memory.board;
	if (!board || !ctx) return null;
	return <Editor {...props} {...ctx} board={board} />;
}
function Editor({
	flow,
	original,
	branch,
	phone,
	rules,
	directory,
	writes,
	onClose,
	onMenu,
	tabs,
	board,
	checks,
}: Props &
	NonNullable<ReturnType<typeof useHandoff>> & {
		board: NonNullable<ReturnType<typeof useWorkVisit>>["memory"]["board"];
	}) {
	const { timeZone } = useConfig();
	const under = useContext(UnderHead) && !branch;
	const key = branch ? branch.key : original ? `task:${original.id}` : flow;
	const { handoffs, changed } = board;
	const cached = useSyncExternalStore(changed.subscribe, () =>
		handoffs.get(key),
	);
	const [failed, setFailed] = useState(false);
	const [review, setReview] = useState<string>();
	const reassign = fixedAssignee({ rules, directory }, original?.assignee);
	const reviewing =
		!reassign && review && review === original?.standingReview && !cached;
	const busy =
		writes.busy.has(original ? `task:${original.id}` : "create") ||
		(!!original && writes.busy.has(`opening:${original.id}`));
	const stale = cached && cached.version !== original?.version;
	const form: HandoffFields = (!stale && cached) || {
		version: original?.version,
		sourced: !!original?.work?.source,
		title: original?.title ?? "",
		...(original && !original.work?.source
			? documentFields(original.description)
			: {
					document: original?.description ?? branch?.selection?.text ?? "",
					references: [],
					delivery: "",
				}),
		assignee: original?.assignee ?? null,
		selection: branch?.selection,
		...(branch?.gone && { gone: true }),
	};
	const candidate = rules.find((r) => r.name === form.assignee);
	// Saving an unchanged recipient never issues an assignment.
	const rule =
		candidate ??
		(original?.assignee === form.assignee
			? directory?.find((r) => r.name === form.assignee)
			: undefined);
	const portrait = rule ? { name: rule.name, spec: rule.character } : null;
	const missing = !!form.assignee && !rule;
	const description = documentOf(form);
	const disabled = busy || !!stale || missing;
	/** What is made here goes to the coordinator first, so there is one way to send it. */
	const looks = !!checks && !original;
	const coordinator = useCoordinatorName();
	const worded = !!(form.title.trim() || description.trim());
	const canStart = !reassign && !!candidate && !!description.trim() && !branch;
	function update(fields: Partial<HandoffFields>) {
		if (busy || stale) return;
		setReview(undefined);
		handoffs.set(key, { ...form, ...fields });
		changed.emit();
	}
	function clear(held = cached) {
		if (handoffs.get(key) === held) {
			handoffs.delete(key);
			changed.emit();
		}
	}
	async function submit(start: boolean) {
		if (disabled || (start && !canStart) || (looks && !worded)) return;
		setFailed(false);
		const made = original ? undefined : requested(board, key, form);
		const ok = await writes.handoff(
			{
				original,
				...(made && { request: made.request }),
				branch,
				work: branch
					? proof(branch.source, overPassage(form) ? form.selection : undefined)
					: {},
				title: form.title,
				description,
				assignee: form.assignee,
				start,
			},
			(next, left) => {
				clear(made?.held);
				setReview(next);
				// The page of what was made closes the form by opening; nobody is taken there who left.
				if (left && !original) onClose();
			},
		);
		if (!ok) setFailed(true);
	}
	const look = (
		<button
			type="button"
			disabled={disabled || !worded}
			onClick={() => void submit(false)}
		>
			{t("Have {name} look at it", { name: coordinator })}
		</button>
	);
	const save = !looks && (
		<button
			type="button"
			className={phone && !branch && !under ? "link-button" : "secondary"}
			disabled={disabled}
			onClick={() => void submit(false)}
		>
			{t("Save draft")}
		</button>
	);
	const title = t("Handoff document");
	const cancel = (
		<button
			type="button"
			className="link-button"
			disabled={busy}
			onClick={onClose}
		>
			{t("Cancel")}
		</button>
	);
	return (
		<section
			ref={branch && busy ? holdOpen : undefined}
			className={`handoff-editor${branch ? " branch-editor" : " task-detail"}`}
		>
			{!branch && !under && (
				<div className="task-toolbar">
					{cancel}
					{phone ? (
						<>
							<h2>{title}</h2>
							{save}
						</>
					) : (
						onMenu && (
							<button
								type="button"
								className="icon-button task-menu"
								aria-label={t("Task actions")}
								disabled={busy}
								onClick={onMenu}
							>
								<Icon name="more" />
							</button>
						)
					)}
				</div>
			)}
			<div className="task-content">
				{branch ? (
					<BranchStart
						title={branch.title}
						form={form}
						busy={busy}
						update={update}
					/>
				) : (
					<>
						{!under && (
							<div className="task-heading">
								{!phone && <TaskPortrait agent={portrait} size={60} />}
								<div>
									{!phone && <h2>{form.title || title}</h2>}
									<span>
										{[
											title,
											original && when(original.createdAt, timeZone),
											!original?.work?.initial &&
												!original?.sessions.length &&
												t("Not started"),
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</div>
							</div>
						)}
						{tabs}
						{original?.work?.source && (
							<WorkOrigin source={original.work.source} />
						)}
					</>
				)}
				{stale && (
					<div role="alert">
						{t("This task changed. Check it before trying again.")}
						<details>
							<summary>{t("Unsent draft")}</summary>
							<p>{cached.title}</p>
							<pre>{documentOf(cached)}</pre>
						</details>
						<button type="button" className="secondary" onClick={() => clear()}>
							{t("Use current version")}
						</button>
					</div>
				)}
				{failed && (
					<p role="alert">
						{writes.error ||
							t(
								"Check the task list before trying again. Your changes may already be saved.",
							)}
					</p>
				)}
				<fieldset disabled={busy || !!stale}>
					<label>
						{t("Task title")}
						<TextField
							name="title"
							autoComplete="off"
							value={form.title}
							onChange={(e) => update({ title: e.currentTarget.value })}
						/>
					</label>
					<label>
						{branch ? t("Handoff document (editable)") : t("What needs doing?")}
						<TextArea
							rows={branch ? 7 : 4}
							name="document"
							autoComplete="off"
							value={form.document}
							onChange={(e) => update({ document: e.currentTarget.value })}
						/>
					</label>
					{!branch && (
						<>
							<div className="handoff-references">
								<span>
									{t("References (names only, no change to file access)")}
								</span>
								{form.references.map(({ id, name }, i) => (
									<span className="handoff-chip" key={id}>
										<Icon name="file" size={16} />
										<TextField
											aria-label={t("Reference name")}
											value={name}
											onChange={(e) =>
												update({
													references: form.references.with(i, {
														id,
														name: e.currentTarget.value,
													}),
												})
											}
										/>
										<button
											type="button"
											className="icon-button"
											aria-label={t("Remove reference")}
											onClick={() =>
												update({
													references: form.references.filter(
														(_, index) => index !== i,
													),
												})
											}
										>
											<Icon name="close" size={16} />
										</button>
									</span>
								))}
								<button
									type="button"
									className="secondary"
									onClick={() =>
										update({
											references: [
												...form.references,
												{ id: crypto.randomUUID(), name: "" },
											],
										})
									}
								>
									<Icon name="plus" size={16} />
									{t("Add reference")}
								</button>
							</div>
							<label>
								{t("Deliverable")}
								<TextArea
									name="delivery"
									rows={1}
									value={form.delivery}
									onChange={(e) => update({ delivery: e.currentTarget.value })}
								/>
							</label>
							{description !== form.document && (
								<div>
									<strong>{title}</strong>
									<pre>{description}</pre>
								</div>
							)}
						</>
					)}
					<label>
						{t("Assign to")}
						<span className="handoff-recipient">
							<TaskPortrait agent={portrait} size={30} />
							<Select
								value={form.assignee ?? ""}
								onChange={(e) =>
									update({ assignee: e.currentTarget.value || null })
								}
							>
								<option value="">
									{looks
										? t("Let {name} suggest", { name: coordinator })
										: t("Unassigned")}
								</option>
								{form.assignee && !candidate && (
									<option disabled hidden={!!rule} value={form.assignee}>
										{rule
											? rule.displayName || rule.name
											: t("That rule is no longer available. Choose another.")}
									</option>
								)}
								{rules.map((r) => (
									<option key={r.name} value={r.name}>
										{r.displayName || r.name} · {r.name}
									</option>
								))}
							</Select>
						</span>
					</label>
				</fieldset>
				{reviewing && original && rule && (
					<StandingReview
						key={review}
						document={original.description}
						knight={`${rule.displayName || rule.name} · ${rule.name}`}
						disabled={disabled}
						confirm={() => {
							setReview(undefined);
							writes.confirmStanding(review);
						}}
					/>
				)}
				{branch && (
					<div className="branch-notice">
						<strong>{t("The knight receives only the document above.")}</strong>
						<p>
							{t(
								"Original messages and attachments stay behind. Paste anything needed into the document.",
							)}
						</p>
					</div>
				)}
			</div>
			<footer className="task-footer">
				{!branch && !reviewing && (
					<p>
						<Icon name="file" size={16} />
						{looks
							? t(
									"{name} looks for duplicates and drafts the handoff. No knight starts until you confirm it.",
									{ name: coordinator },
								)
							: handoffHint(reassign, original?.standing)}
					</p>
				)}
				<div className="handoff-buttons">
					{branch ? (
						<>
							{cancel}
							{looks ? (
								look
							) : (
								<button
									type="button"
									disabled={disabled}
									onClick={() => void submit(false)}
								>
									{t("Save branch draft")}
								</button>
							)}
						</>
					) : (
						<>
							<small>
								{cached ? t("Unsaved changes") : original ? t("Saved") : null}
							</small>
							{(!phone || under) && save}
							{looks && look}
							{!looks && !reviewing && (
								<button
									type="button"
									key={original?.version}
									disabled={disabled || !canStart}
									onClick={() => void submit(true)}
								>
									{t("Start")}
								</button>
							)}
						</>
					)}
				</div>
			</footer>
		</section>
	);
}
