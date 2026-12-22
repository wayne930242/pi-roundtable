import { type KeyboardEvent, useState } from "react";
import type { TaskRuleView } from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import type { useBoard } from "../lib/board-state.ts";
import { translate as t } from "../lib/messages.ts";
import { listedEntries } from "../lib/primary-chat.ts";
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
	const [requestId] = useState(() => kept?.requestId ?? crypto.randomUUID());
	const [problem, report] = useState<string>();
	const [busy, setBusy] = useState(false);
	// The fixed entries are spoken with in their own conversations and take no tasks.
	const entries = useSelector((state) =>
		listedEntries(state).map((view) => view.name),
	);
	const rules =
		data.book?.rules.filter((rule) => !entries.includes(rule.name)) ?? [];
	const chosen = rules.find((rule) => rule.name === who);
	const edit = (next: { title?: string; assignee?: string | null }) => {
		const held = { requestId, title, assignee: who, ...next };
		setTitle(held.title);
		setWho(held.assignee);
		report(undefined);
		if (memory)
			memory.board.newTask =
				held.title || held.assignee !== null ? held : undefined;
	};
	const saved = () => {
		if (memory) memory.board.newTask = undefined;
	};
	const words = title.trim();
	const failed = () => {
		setBusy(false);
		report(
			t(
				"Check the task list before trying again. Your changes may already be saved.",
			),
		);
	};
	async function keep() {
		if (busy) return;
		setBusy(true);
		const input = { title: words, assignee: chosen?.name ?? null };
		const made = await writes.keep({ requestId, ...input });
		if (!made) return failed();
		saved();
		close();
		// A lost answer had kept it before these words: its page shows what it says.
		if (made.title !== input.title || made.assignee !== input.assignee)
			board.action({ kind: "open", selection: { taskId: made.id } });
		else toast(t("Kept for later"));
	}
	async function start() {
		if (busy) return;
		if (!chosen) return report(t("Choose a knight to start with."));
		if (!words) {
			saved();
			return show({ kind: "direct", assignee: chosen.name });
		}
		setBusy(true);
		// Once the task is there its page opens, and the sheet goes with the address.
		const input = { requestId, title: words, assignee: chosen.name };
		if (!(await writes.begin(input, saved))) failed();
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
				{problem && <p role="alert">{problem}</p>}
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
