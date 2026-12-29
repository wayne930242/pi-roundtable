import { useRef, useState } from "react";
import type { TaskTodoCreateInput, TaskTodoView } from "../../src/api-types.ts";
import { store, useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { draftOf, keepDraft, replyOf } from "../lib/drafts.ts";
import { translate as t } from "../lib/messages.ts";
import { coordinatorEnabled, listedCoordinator } from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { checkTodo } from "../lib/todo-writes.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { Checkbox, Radio, TextArea } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { holdOpen } from "./task-rule-sheet.tsx";

type Props = { close(): void; current(): boolean } & (
	| {
			kind: "create";
			items: TaskTodoView[];
			create(input: TaskTodoCreateInput): Promise<boolean>;
	  }
	| {
			kind: "assign";
			item: TaskTodoView;
			taskId: string;
			assign(assignee: string, display: string): Promise<boolean>;
	  }
);

export function AssignmentHint() {
	return (
		<div className="todo-hint">
			<Icon name="moon" size={17} />
			<div>
				{t("Assigning a to-do does not wake the knight. Only Start work does.")}
				<br />
				{t(
					"The knight gets only this to-do and its discussion, not the original conversation or files. The previous assignment no longer works.",
				)}
			</div>
		</div>
	);
}

export function TodoSheet(props: Props) {
	const rules = useHandoff()?.rules ?? [];
	const config = useConfig();
	const guide = useSelector((state) => {
		const key = listedCoordinator(state);
		const room = key ? state.rooms[key]?.view : undefined;
		return room && !room.readOnly ? room : undefined;
	});
	const arrange =
		props.kind === "assign" && coordinatorEnabled(config) && guide;
	const current = props.kind === "assign" ? props.item.assignee : undefined;
	const [choice, select] = useState<string | null | undefined>(current);
	const [text, edit] = useState("");
	const [deps, setDeps] = useState<string[]>([]);
	const [error, warn] = useState("");
	const [busy, setBusy] = useState(false);
	const saving = useRef(false);
	const selected = rules.find((r) => r.name === choice);
	const draft = arrange && choice === null;
	const name = selected?.displayName || selected?.name || "";
	const label = guide?.displayName || guide?.name || "";
	const missing =
		props.kind === "create" &&
		deps.some((id) => !props.items.some((item) => item.id === id));
	const disabled =
		busy ||
		(!draft &&
			(!selected || (props.kind === "assign" && current === choice))) ||
		(props.kind === "create" && (!text.trim() || missing));
	const prompt =
		props.kind === "assign" && draft
			? t(
					"Please choose a knight for to-do {id} on task {task}. Do not start work.",
					{ id: props.item.id, task: props.taskId },
				)
			: "";
	async function submit() {
		if (disabled || saving.current || !props.current()) return;
		if (draft && guide && listedCoordinator(store.getState()) === guide.key) {
			if (draftOf(guide.key) || replyOf(guide.key))
				return warn(
					t(
						"There is an unsent draft in this chat. Finish it before preparing another.",
					),
				);
			keepDraft(guide.key, prompt);
			navigate("room", guide.key);
			return;
		}
		if (!selected) return;
		saving.current = true;
		setBusy(true);
		warn("");
		try {
			const ok =
				props.kind === "create"
					? await props.create({
							title: text.trim(),
							assignee: selected.name,
							...(deps.length && { dependsOn: deps }),
						})
					: await props.assign(selected.name, name);
			if (ok) props.close();
			else warn(checkTodo());
		} finally {
			saving.current = false;
			setBusy(false);
		}
	}
	return (
		<Sheet
			open
			title={props.kind === "create" ? t("New to-do") : t("Assign to")}
			holdsWords
			onClose={props.close}
		>
			<form
				className="todo-sheet"
				ref={busy ? holdOpen : undefined}
				onSubmit={(e) => {
					e.preventDefault();
					const dialog = e.currentTarget.closest("dialog");
					if (dialog?.dataset.state !== "closing" && !dialog?.dataset.dragging)
						void submit();
				}}
			>
				{props.kind === "create" && (
					<label>
						{t("What needs doing?")}
						<TextArea
							rows={2}
							autoComplete="off"
							value={text}
							readOnly={busy}
							onChange={(e) => edit(e.currentTarget.value)}
						/>
					</label>
				)}
				<fieldset disabled={busy}>
					{props.kind === "create" && <legend>{t("Assign to")}</legend>}
					{rules.map((rule) => (
						<label key={rule.name}>
							<Radio
								name="todo-recipient"
								aria-label={rule.displayName || rule.name}
								checked={choice === rule.name}
								onChange={() => select(rule.name)}
							/>
							<TaskPortrait
								agent={{ name: rule.name, spec: rule.character }}
								size={32}
							/>
							<span>{rule.displayName || rule.name}</span>
							{current === rule.name && (
								<small>{t("Currently assigned")}</small>
							)}
						</label>
					))}
					{arrange && (
						<label>
							<Radio
								name="todo-recipient"
								aria-label={t("Let {name} decide", { name: label })}
								checked={choice === null}
								onChange={() => select(null)}
							/>
							<TaskPortrait
								agent={{ name: arrange.name, spec: arrange.character }}
								size={32}
							/>
							<span>{t("Let {name} decide", { name: label })}</span>
							<small>{t("Draft only")}</small>
						</label>
					)}
				</fieldset>
				{props.kind === "create" && !!props.items.length && (
					<fieldset disabled={busy}>
						<legend>{t("Prerequisites (optional)")}</legend>
						{props.items.map((row) => (
							<label key={row.id}>
								<Checkbox
									aria-label={row.title}
									checked={deps.includes(row.id)}
									onChange={(e) =>
										setDeps(
											e.currentTarget.checked
												? [...deps, row.id]
												: deps.filter((id) => id !== row.id),
										)
									}
								/>
								<span>{row.title}</span>
							</label>
						))}
					</fieldset>
				)}
				{draft ? (
					<p>
						{t("Review the draft in chat. Nothing is sent or assigned yet.")}
						<br />
						{prompt}
					</p>
				) : (
					<AssignmentHint />
				)}
				{(error || missing) && <p role="alert">{error || checkTodo()}</p>}
				<button
					type="submit"
					key={JSON.stringify([choice, text, deps])}
					disabled={disabled}
				>
					{busy
						? t("Saving…")
						: draft
							? t("Review draft with {name}", { name: label })
							: props.kind === "create"
								? t("Add to-do")
								: t("Reassign to {name}", { name })}
				</button>
			</form>
		</Sheet>
	);
}
