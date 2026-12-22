import type { CharacterSpec } from "pi-roundtable/characters";
import { useState } from "react";
import { useKit } from "../lib/kit.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { translate as t } from "../lib/messages.ts";
import { usePane } from "../lib/pane.ts";
import css from "../styles/task-rule-sheet.css" with { type: "text" };
import { Dialog } from "./dialog.tsx";
import { Radio, TextArea } from "./fields.tsx";
import { TaskPortrait } from "./task-index.tsx";

export interface TaskRuleSubmission {
	title: string;
	agent: string | null;
	handoff?: string;
}

interface RuleDraft {
	text: string;
	agent: string | null | undefined;
}

export interface TaskRuleSheetProps {
	mode: "create" | "assign";
	/** Keep unsaved fields off the page until the same owner is reauthorized. */
	suspended?: boolean;
	requireChoice?: boolean;
	warning?: string;
	mainLabel: string;
	rules: readonly {
		name: string;
		displayName: string;
		character?: CharacterSpec;
	}[];
	/** A change of the task is on its way already. */
	busy?: boolean | undefined;
	/** What was typed and chosen before the sheet went with its page. */
	draft?: RuleDraft | undefined;
	onEdit?(draft: RuleDraft): void;
	onCancel(): void;
	onSubmit(draft: TaskRuleSubmission): Promise<boolean>;
}

/** Sheet closes the native dialog before calling onClose. Intercept dismissal at its source while saving. */
export function holdOpen(form: HTMLElement | null) {
	const dialog = form?.closest("dialog");
	if (!form || !dialog) return;
	const guard = (event: Event) => {
		if (event.target instanceof Node && form.contains(event.target)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
	};
	// Escape, the backdrop, and the start of a handle drag, respectively.
	const events = ["cancel", "click", "pointerdown"];
	for (const event of events) dialog.addEventListener(event, guard, true);
	return () => {
		for (const event of events) dialog.removeEventListener(event, guard, true);
	};
}

/** Mount for one task. Changing modes must not turn a title into a handoff. */
export function TaskRuleSheet(props: TaskRuleSheetProps) {
	installStyle("task-rule-sheet", css);
	return <RuleForm key={props.mode} {...props} />;
}

function RuleForm({
	mode,
	suspended,
	requireChoice,
	warning,
	mainLabel,
	rules,
	busy: saving,
	draft: held,
	onEdit,
	onCancel,
	onSubmit,
}: TaskRuleSheetProps) {
	const create = mode === "create";
	const steady = !!usePane();
	const title = create
		? t("New task")
		: steady
			? t("Assign knight")
			: t("Assign rule");
	const kit = useKit();
	const [draft, setDraft] = useState<RuleDraft>(
		held ?? { text: "", agent: requireChoice ? undefined : null },
	);
	const { text, agent } = draft;
	const edit = (next: Partial<RuleDraft>) => {
		setDraft({ ...draft, ...next });
		onEdit?.({ ...draft, ...next });
	};
	const [status, setStatus] = useState<
		"editing" | "saving" | "failed" | "accepted"
	>("editing");
	const busy = !!saving || status === "saving";
	const missing =
		typeof agent === "string" && !rules.some((rule) => rule.name === agent);
	if (suspended || status === "accepted") return null;
	async function submit() {
		if (busy || missing || agent === undefined) return;
		const value = text.trim();
		setStatus("saving");
		try {
			const accepted = await onSubmit({
				title: create ? value : "",
				agent,
				...(!create && value ? { handoff: value } : {}),
			});
			setStatus(accepted ? "accepted" : "failed");
		} catch {
			setStatus("failed");
		}
	}
	return (
		<Dialog
			open
			title={title}
			holdsWords
			onClose={() => {
				if (!busy) onCancel();
			}}
		>
			<form
				className="task-rule-sheet"
				ref={busy ? holdOpen : undefined}
				onSubmit={(event) => {
					event.preventDefault();
					const sheet = event.currentTarget.closest("dialog");
					if (sheet?.dataset.state === "closing" || sheet?.dataset.dragging)
						return;
					void submit();
				}}
			>
				<header>
					<button
						className="link-button"
						type="button"
						disabled={busy}
						onClick={onCancel}
					>
						{t("Cancel")}
					</button>
					<h2>{title}</h2>
					<button
						className="link-button"
						type="submit"
						disabled={busy || missing || agent === undefined}
					>
						{busy ? t("Saving…") : create ? t("Create") : t("Assign")}
					</button>
				</header>
				{missing ? (
					<p role="alert">
						{t("That rule is no longer available. Choose another.")}
					</p>
				) : (
					(warning || status === "failed") && (
						<p role="alert">
							{warning ??
								t(
									"Check the task list before trying again. Your changes may already be saved.",
								)}
						</p>
					)
				)}
				<label>
					{create
						? t("What needs doing? (optional)")
						: t("Handoff summary (optional)")}
					<TextArea
						rows={2}
						autoComplete="off"
						value={text}
						readOnly={busy}
						onChange={(event) => edit({ text: event.currentTarget.value })}
						placeholder={
							create
								? t("For example: Draft the year-end survey questions")
								: undefined
						}
					/>
				</label>
				{!create && (
					<p>
						{t("The new knight gets only this summary, not prior messages.")}
					</p>
				)}
				<fieldset disabled={busy}>
					<legend>{steady ? t("Which knight?") : t("Which rule?")}</legend>
					<label>
						<Radio
							name="task-rule"
							checked={agent === null}
							onChange={() => edit({ agent: null })}
						/>
						<TaskPortrait
							agent={{
								name: mainLabel,
								spec: kit?.resolveCharacter({ class: "wizard" }),
							}}
							size={32}
						/>
						<span>{t("Let {name} decide", { name: mainLabel })}</span>
						<small>{t("Choose at start")}</small>
					</label>
					{rules.map((rule) => (
						<label key={rule.name}>
							<Radio
								name="task-rule"
								checked={agent === rule.name}
								onChange={() => edit({ agent: rule.name })}
							/>
							<TaskPortrait
								agent={{ name: rule.name, spec: rule.character }}
								size={32}
							/>
							<span>{rule.displayName || rule.name}</span>
							{rule.displayName && rule.displayName !== rule.name && (
								<small>{rule.name}</small>
							)}
						</label>
					))}
				</fieldset>
				<p>
					{steady
						? t(
								"Choosing a knight does not start work. It starts when you press Start or send the first message.",
							)
						: t(
								"Choosing a rule does not start work. Start the knight or send the first message when you’re ready.",
							)}
				</p>
			</form>
		</Dialog>
	);
}
