import {
	type RefObject,
	type SyntheticEvent,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { WebhookView } from "../../src/webhooks/types.ts";
import { messageOf } from "../lib/api.ts";
import { translate as t } from "../lib/messages.ts";
import { signal } from "../lib/signal.ts";
import { Checkbox, Radio, Select } from "./fields.tsx";
import { SearchField } from "./search-field.tsx";
import { Failure } from "./states.tsx";
import { holdOpen } from "./task-rule-sheet.tsx";
import {
	entryLabeler,
	type HookDestination,
	type HookEntry,
	type HookSelection,
	type HookTask,
	recipientLabel,
	TaskStatus,
} from "./webhook-recipient.tsx";
import { WebhookSheet } from "./webhook-sheet.tsx";

export interface DestinationEditor {
	owner: true;
	/** Change with the owner/grant. The caller supplies only currently permitted choices. */
	scope: string;
	hook: Pick<WebhookView, "id" | "name">;
	initial?: HookDestination;
	entries: readonly HookEntry[];
	tasks: readonly HookTask[];
	onSave(selection: HookSelection): Promise<void>;
	onClose(): void;
}

export function WebhookDestinationDialog(
	props: DestinationEditor | { owner: false },
) {
	const submitting = useRef(false);
	if (!props.owner) return null;
	const { initial, scope, hook } = props;
	const key = JSON.stringify([
		scope,
		hook.id,
		initial?.kind,
		initial?.kind === "task" ? initial.task.id : initial?.entry.id,
		initial?.kind === "entry" && initial.createTask,
	]);
	return (
		<WebhookSheet
			title={t("Set destination: {name}", { name: hook.name })}
			onClose={props.onClose}
			busy={submitting}
		>
			<Editor key={key} {...props} submitting={submitting} />
		</WebhookSheet>
	);
}

type Draft =
	| { kind: "entry"; entryId: string; createTask: boolean }
	| { kind: "task"; query: string; taskId: string };
function draftFrom(initial?: HookDestination): Draft {
	return initial?.kind === "task"
		? { kind: "task", query: "", taskId: initial.task.id }
		: {
				kind: "entry",
				entryId: initial?.entry.id ?? "",
				createTask: initial?.createTask ?? false,
			};
}

function holdSavingEditor(form: HTMLFormElement | null) {
	const dialog = form?.closest("dialog");
	if (!form || !dialog) return;
	const release = holdOpen(form);
	const close = dialog.querySelector<HTMLButtonElement>(".sheet-head button");
	if (close) close.disabled = true;
	// Repeated Escape can issue a non-cancelable close request. Engines that
	// ignore closedby must not turn the resulting native close into onClose.
	const prior = dialog.getAttribute("closedby");
	dialog.setAttribute("closedby", "none");
	const restore = (event: Event) => {
		if (event.target !== dialog) return;
		event.stopImmediatePropagation();
		if (dialog.isConnected && !dialog.open) {
			dialog.showModal();
			form.querySelector<HTMLButtonElement>(".hook-leave")?.focus();
		}
	};
	dialog.addEventListener("close", restore, true);
	return () => {
		dialog.removeEventListener("close", restore, true);
		if (prior === null) dialog.removeAttribute("closedby");
		else dialog.setAttribute("closedby", prior);
		release?.();
		if (close) close.disabled = false;
	};
}

// An explicit exit leaves the request running. A reopened editor must not post a
// second write over it. Never cache a draft, a recipient or a server response here.
const writers = new Map<string, symbol>();
const writes = signal();

function Editor({
	scope,
	hook,
	initial,
	entries,
	tasks,
	onSave,
	onClose,
	submitting,
}: DestinationEditor & { submitting: RefObject<boolean> }) {
	const group = useId();
	const entryLabel = entryLabeler(entries);
	const [draft, setDraft] = useState(() => draftFrom(initial));
	const [failure, setFailure] = useState<string>();
	const writeKey = JSON.stringify([scope, hook.id]);
	const [writer] = useState(() => Symbol());
	const pending = writes.use(() => writers.get(writeKey));
	const busy = pending === writer;
	const current = useRef(false);
	const leave = useRef<HTMLButtonElement>(null);
	const retry = useRef<HTMLButtonElement>(null);
	const resultList = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		current.current = true;
		return () => {
			current.current = false;
			submitting.current = false;
		};
	}, [submitting]);
	useLayoutEffect(() => {
		if (busy) leave.current?.focus();
		else if (failure) {
			retry.current?.focus();
			// The sticky actions can cover a rejection below a long selection.
			retry.current?.form
				?.querySelector('[role="alert"]')
				?.scrollIntoView?.({ block: "center" });
		}
	}, [busy, failure]);
	const entry = draft.kind === "entry";
	const query = entry ? "" : draft.query;
	const words = query.trim().toLowerCase();
	const results = tasks.filter((task) =>
		task.name.toLowerCase().includes(words),
	);
	const selectedIndex =
		entry || !draft.taskId
			? -1
			: results.findIndex((task) => task.id === draft.taskId);
	const selected = results[selectedIndex];
	const chosen =
		entry && draft.entryId
			? entries.find((option) => option.id === draft.entryId)
			: undefined;
	// A preselected task may be far below the first screen of results.
	useLayoutEffect(() => {
		const list = resultList.current;
		if (!list) return;
		const pressed = list.children[selectedIndex];
		if (!pressed) {
			list.scrollTop = 0;
			return;
		}
		const item = pressed.getBoundingClientRect();
		const bounds = list.getBoundingClientRect();
		if (item.top < bounds.top || item.bottom > bounds.bottom)
			list.scrollTop += item.top - bounds.top;
	}, [selectedIndex]);
	// Forget a removed choice permanently, even if a later refresh lists the same ID.
	if (entry && draft.entryId && !chosen) setDraft(draftFrom());
	if (!entry && draft.taskId && !selected) setDraft({ ...draft, taskId: "" });
	if (pending && !busy) return <p role="status">{t("Saving…")}</p>;
	const change = (next: Draft) => {
		setFailure(undefined);
		setDraft(next);
	};
	const save = async (event: SyntheticEvent<HTMLFormElement>) => {
		event.preventDefault();
		const sheet = event.currentTarget.closest("dialog");
		if (!sheet?.open || sheet.dataset.dragging) return;
		if (submitting.current || writers.has(writeKey) || (!chosen && !selected))
			return;
		submitting.current = true;
		writers.set(writeKey, writer);
		writes.emit();
		setFailure(undefined);
		try {
			if (entry)
				await onSave({
					kind: "entry",
					entryId: draft.entryId,
					createTask: draft.createTask,
				});
			else await onSave({ kind: "task", taskId: draft.taskId });
		} catch (error) {
			if (current.current) setFailure(messageOf(error));
			return;
		} finally {
			if (current.current) submitting.current = false;
			writers.delete(writeKey);
			writes.emit();
		}
		if (current.current) onClose();
	};
	return (
		<form
			className="hook-editor"
			ref={busy ? holdSavingEditor : undefined}
			onSubmit={save}
			aria-busy={busy}
		>
			<p className="meta">
				{t("Each webhook sends notifications to just one destination.")}
			</p>
			<fieldset disabled={busy} className="hook-choice" data-selected={entry}>
				<div className="hook-entry">
					<label>
						<Radio
							name={group}
							value="entry"
							checked={entry}
							onChange={() => change(draftFrom())}
						/>
						{t("Fixed entry")}
					</label>
					<Select
						aria-label={t("Choose an entry")}
						disabled={!entry}
						value={chosen?.id ?? ""}
						onChange={(event) =>
							change({
								kind: "entry",
								entryId: event.target.value,
								createTask: false,
							})
						}
					>
						<option value="">{t("Choose an entry")}</option>
						{entries.map((option) => (
							<option key={option.id} value={option.id}>
								{entryLabel(option)}
							</option>
						))}
					</Select>
				</div>
				<p className="meta">{t("Report only by default.")}</p>
				{chosen && entryLabel(chosen) !== chosen.name && (
					<strong className="hook-identity">{entryLabel(chosen)}</strong>
				)}
				<label>
					<Checkbox
						disabled={!chosen}
						checked={entry && draft.createTask}
						onChange={(event) => {
							if (entry) change({ ...draft, createTask: event.target.checked });
						}}
					/>
					<span className="hook-long">
						{t("Create one task for every notification")}
					</span>
					<span className="hook-short">
						{t("Create tasks without starting them")}
					</span>
				</label>
				<p className="meta hook-long">
					{t(
						"New tasks appear on the board without starting. Only the owner can enable this option.",
					)}
				</p>
			</fieldset>
			<fieldset disabled={busy} className="hook-choice" data-selected={!entry}>
				<label>
					<Radio
						name={group}
						value="task"
						checked={!entry}
						onChange={() => change({ kind: "task", taskId: "", query: "" })}
					/>
					{t("Existing task")}
				</label>
				<p className="meta">
					{t(
						"Its lead knight handles the notification. No new task is created.",
					)}
				</p>
				<fieldset disabled={entry} className="hook-search">
					<SearchField
						label={t("Search by task name")}
						value={query}
						onChange={(value) =>
							change({ kind: "task", taskId: "", query: value })
						}
					/>
					<div className="hook-results" ref={resultList}>
						{results.map((task) => (
							<button
								key={task.id}
								type="button"
								className="secondary"
								data-task={task.id}
								aria-pressed={selected?.id === task.id}
								onClick={() => change({ kind: "task", query, taskId: task.id })}
							>
								<span>{recipientLabel(task)}</span>
								<TaskStatus task={task} />
							</button>
						))}
						{!results.length && (
							<p className="meta">{t("No matching tasks.")}</p>
						)}
					</div>
				</fieldset>
				<div aria-live="polite">
					{selected && (
						<strong className="hook-identity">
							{recipientLabel(selected)}
						</strong>
					)}
					{selected && selected.state !== "active" ? (
						<div className="hook-notice">
							<strong>
								{selected.state === "archived"
									? t("This task is archived.")
									: t("This task is completed.")}
							</strong>
							<p>
								{selected.state === "archived"
									? t("Saving does not unarchive the task.")
									: t("Saving does not reopen the task.")}
							</p>
							<p>
								{t(
									"The original task reopens only when a notification arrives.",
								)}
							</p>
						</div>
					) : (
						!selected && (
							<p className="meta">
								{t(
									"Completed and archived tasks reopen only when a notification arrives.",
								)}
							</p>
						)
					)}
				</div>
			</fieldset>
			{failure && <Failure message={failure} />}
			<div className="actions">
				<button
					type="button"
					className="secondary"
					disabled={busy}
					onClick={onClose}
				>
					{t("Cancel")}
				</button>
				<button
					ref={retry}
					type="submit"
					disabled={busy || (!chosen && !selected)}
				>
					{busy ? t("Saving…") : t("Save")}
				</button>
				{busy && (
					<button
						ref={leave}
						type="button"
						className="secondary hook-leave"
						onClick={onClose}
					>
						{t("Close and keep saving")}
					</button>
				)}
			</div>
		</form>
	);
}
