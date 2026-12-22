import { type KeyboardEvent, useState } from "react";
import type { TaskRuleView } from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import type { useBoard } from "../lib/board-state.ts";
import { MadeBefore } from "../lib/made-before.ts";
import { translate as t } from "../lib/messages.ts";
import { listedEntries } from "../lib/primary-chat.ts";
import type { NewWords } from "../lib/task-creates.ts";
import { toast } from "../lib/toast.ts";
import { TextField } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { holdOpen } from "./task-rule-sheet.tsx";
import { Interrupted, type NewWork } from "./work-new.tsx";

/** One choice of who does it, by portrait. */
function Who({
	name,
	rule,
	chosen,
	pick,
}: {
	name: string;
	rule: TaskRuleView | undefined;
	chosen: boolean;
	pick(): void;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a face to press; the arrows move among them as among radio buttons
		<button
			type="button"
			role="radio"
			aria-checked={chosen}
			tabIndex={chosen ? 0 : -1}
			onClick={pick}
		>
			<TaskPortrait
				agent={rule ? { name: rule.name, spec: rule.character } : null}
				size={44}
			/>
			<span>{name}</span>
		</button>
	);
}

/** The arrows choose the next or the one before, as among radio buttons. */
function byArrow(event: KeyboardEvent<HTMLDivElement>) {
	const by = /^Arrow(Right|Down)$/.test(event.key)
		? 1
		: /^Arrow(Left|Up)$/.test(event.key)
			? -1
			: 0;
	if (!by) return;
	event.preventDefault();
	const all = [
		...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'),
	];
	const at = all.findIndex(
		(one) => one.getAttribute("aria-checked") === "true",
	);
	const next = all[(at + by + all.length) % all.length];
	next?.focus();
	next?.click();
}

/**
 * What to do and who does it. Keeping it starts nobody; Start gives it to the knight at once, and
 * without words opens an empty conversation with them. What was typed is still there after the
 * sheet closed unused.
 */
export function NewTaskSheet({
	board,
	flow,
	show,
	close,
}: {
	board: ReturnType<typeof useBoard>;
	flow: string;
	show(panel: NewWork, resume?: string): void;
	close(): void;
}) {
	const { data, writes, memory } = board;
	const kept = memory?.board.newTask;
	const [title, setTitle] = useState(kept?.title ?? "");
	const [who, setWho] = useState<string | null>(kept?.assignee ?? null);
	// The host makes one task of it, however often it is sent after an answer was lost.
	const [requestId, renew] = useState(
		() => kept?.requestId ?? crypto.randomUUID(),
	);
	const [problem, report] = useState<string | MadeBefore>();
	const [busy, setBusy] = useState(false);
	// The fixed entries are spoken with in their own conversations and take no tasks.
	const entries = useSelector((state) =>
		listedEntries(state).map((view) => view.name),
	);
	const rules =
		data.book?.rules.filter((rule) => !entries.includes(rule.name)) ?? [];
	const chosen = rules.find((rule) => rule.name === who);
	const hold = (next: Partial<NewWords>) => {
		// An answer that came meanwhile can have ended the request these words began with.
		const id = memory?.board.newTask?.requestId ?? requestId;
		const held = { requestId: id, title, assignee: who, ...next };
		if (memory) memory.board.newTask = held;
		return held;
	};
	const edit = (next: { title?: string; assignee?: string | null }) => {
		const held = hold(next);
		setTitle(held.title);
		setWho(held.assignee);
		report(undefined);
	};
	/** Ends the words that were sent. Others, typed for the next task since, stay and are a request of their own. */
	const saved = (sent: NewWords) => {
		const held = memory?.board.newTask;
		if (!memory || held?.requestId !== sent.requestId) return;
		const same = held.title === sent.title && held.assignee === sent.assignee;
		memory.board.newTask = same
			? undefined
			: { ...held, requestId: crypto.randomUUID() };
	};
	const words = title.trim();
	/** What was typed stays, for a task of its own where an earlier request had made one of other words. */
	const failed = (sent: NewWords, before: MadeBefore | undefined) => {
		setBusy(false);
		if (before) {
			const next = crypto.randomUUID();
			renew(next);
			const held = memory?.board.newTask;
			if (memory && held?.requestId === sent.requestId)
				memory.board.newTask = { ...held, requestId: next };
			return report(before);
		}
		report(
			t(
				"Check the task list before trying again. Your changes may already be saved.",
			),
		);
	};
	async function keep() {
		if (busy) return;
		setBusy(true);
		const sent = hold({ assignee: chosen?.name ?? null });
		const made = await writes.keep({ ...sent, title: words });
		if (!made || made instanceof MadeBefore) return failed(sent, made);
		saved(sent);
		close();
		toast(t("Kept for later"));
	}
	async function start() {
		if (busy) return;
		if (!chosen) return report(t("Choose a knight to start with."));
		if (!words) {
			saved(hold({}));
			return show({ kind: "direct", assignee: chosen.name });
		}
		setBusy(true);
		// Once the task is there the sheet goes, also from under a person who went to another page.
		const sent = hold({ assignee: chosen.name });
		const made = await writes.begin(
			{ ...sent, title: words },
			{ made: () => saved(sent), opened: close },
		);
		if (!made || made instanceof MadeBefore) failed(sent, made);
	}
	return (
		<Sheet
			title={t("New task")}
			open
			onClose={() => {
				if (!busy) close();
			}}
		>
			<form
				className="new-task"
				ref={busy ? holdOpen : undefined}
				onSubmit={(event) => {
					event.preventDefault();
					// Enter in the field starts nobody.
					void keep();
				}}
			>
				<label>
					{t("What is to be done")}
					<TextField
						autoComplete="off"
						value={title}
						readOnly={busy}
						placeholder={t("For example: Draft the year-end survey questions")}
						onChange={(event) => edit({ title: event.currentTarget.value })}
					/>
				</label>
				<div className="new-who">
					<span id="new-who">{t("Who takes it")}</span>
					<div role="radiogroup" aria-labelledby="new-who" onKeyDown={byArrow}>
						<Who
							name={t("Nobody yet")}
							rule={undefined}
							chosen={!chosen}
							pick={() => edit({ assignee: null })}
						/>
						{rules.map((rule) => (
							<Who
								key={rule.name}
								name={rule.displayName || rule.name}
								rule={rule}
								chosen={rule === chosen}
								pick={() => edit({ assignee: rule.name })}
							/>
						))}
					</div>
				</div>
				{problem instanceof MadeBefore ? (
					<p role="alert">
						{problem.message}{" "}
						<button
							type="button"
							className="link-button"
							onClick={() =>
								board.action({
									kind: "open",
									selection: { taskId: problem.task.id },
								})
							}
						>
							{t("Open that task")}
						</button>
					</p>
				) : (
					problem && <p role="alert">{problem}</p>
				)}
				<div className="new-acts">
					<button type="submit" className="secondary" disabled={busy}>
						{t("Keep for later")}
					</button>
					<button type="button" disabled={busy} onClick={() => void start()}>
						{busy ? t("Saving…") : t("Start")}
					</button>
				</div>
				<div className="new-other">
					<button
						type="button"
						className="link-button"
						disabled={busy}
						onClick={() => show({ kind: "handoff" })}
					>
						<Icon name="file" size={16} />
						{t("Write a handoff first")}
					</button>
					{memory &&
						Array.from(
							memory.board.newTasks,
							([id, assignee]) =>
								id !== flow && (
									<Interrupted
										key={id}
										board={memory.board}
										flow={id}
										assignee={assignee}
										show={show}
										busy={busy}
									/>
								),
						)}
				</div>
			</form>
		</Sheet>
	);
}
