import { type KeyboardEvent, useState } from "react";
import type { TaskRuleView } from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import type { useBoard } from "../lib/board-state.ts";
import { MadeBefore } from "../lib/made-before.ts";
import { translate as t } from "../lib/messages.ts";
import { listedEntries } from "../lib/primary-chat.ts";
import { installStandingStyle } from "../lib/standing-style.ts";
import { useCoordinatorName } from "../lib/task-check.ts";
import type { NewTaskWords, NewWords } from "../lib/task-creates.ts";
import { toast } from "../lib/toast.ts";
import { taskMemory } from "../lib/work-return.ts";
import { Checkbox, TextField } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";
import { blankTiming, StandingTimings, timings } from "./standing-timings.tsx";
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

/** The words of an earlier request, or of one that is not known to be a task yet. */
const sameWords = (one: NewWords, other: NewWords) =>
	one.title === other.title &&
	one.assignee === other.assignee &&
	JSON.stringify(one.repeat) === JSON.stringify(other.repeat);

/**
 * What to do and who does it. Where the coordinator looks over new tasks the sheet also asks whether
 * it repeats, and has one way on: to the coordinator. Else keeping it starts nobody; Start gives it to the knight at once, and
 * without words opens an empty conversation with them. What was typed is still there after the
 * sheet closed unused, and so is why it did not become a task.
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
	installStandingStyle();
	const { data, writes, memory } = board;
	const [own] = useState(taskMemory);
	const held = memory?.board ?? own;
	const kept = held.changed.use(() => held.newTask);
	const [title, setTitle] = useState(kept?.title ?? "");
	const [who, setWho] = useState<string | null>(kept?.assignee ?? null);
	// The host makes one task of it, however often it is sent after an answer was lost.
	const [first] = useState(() => kept?.requestId ?? crypto.randomUUID());
	const [repeat, setRepeat] = useState(kept?.repeat);
	const [lacks, setLacks] = useState<string>();
	const [busy, setBusy] = useState(false);
	// The fixed entries are spoken with in their own conversations and take no tasks.
	const entries = useSelector((state) =>
		listedEntries(state).map((view) => view.name),
	);
	const rules =
		data.book?.rules.filter((rule) => !entries.includes(rule.name)) ?? [];
	const chosen = rules.find((rule) => rule.name === who);
	const checks = data.book?.checks === true;
	const coordinator = useCoordinatorName();
	const put = (next: NewTaskWords | undefined) => {
		held.newTask = next;
		held.changed.emit();
	};
	/** The words on the screen, as they are sent now. */
	const send = (assignee: string | null): NewWords => {
		const { requestId = first, missed } = held.newTask ?? {};
		const sent = { requestId, title, assignee, ...(repeat && { repeat }) };
		put({ ...sent, missed });
		return sent;
	};
	const edit = (next: Partial<Omit<NewWords, "requestId">>) => {
		// An answer that came meanwhile can have ended the request these words began with.
		const { requestId = crypto.randomUUID(), missed } = held.newTask ?? {};
		const words = { requestId, missed, title, assignee: who, repeat, ...next };
		put(words);
		setTitle(words.title);
		setWho(words.assignee);
		setRepeat(words.repeat);
		setLacks(undefined);
	};
	/** What is held now is still of the request that was sent, and its words are still the ones sent. */
	const since = (sent: NewWords) => {
		const now = held.newTask;
		const asked = now?.requestId === sent.requestId;
		const same = asked && sameWords(now, sent);
		return { now, asked, same };
	};
	/** Ends the words that were sent. Others, typed for the next task since, stay and are a request of their own. */
	const saved = (sent: NewWords) => {
		const { now, asked, same } = since(sent);
		if (same) put(undefined);
		else if (now && asked)
			put({ ...now, requestId: crypto.randomUUID(), problem: undefined });
	};
	const words = title.trim();
	/** What was typed stays and says why, for a task of its own where an earlier request had made one of other words. */
	const failed = (sent: NewWords, before: MadeBefore | undefined) => {
		setBusy(false);
		const { now, asked, same } = since(sent);
		const requestId = crypto.randomUUID();
		const look = t(
			"Check the task list before trying again. Your changes may already be saved.",
		);
		if (now && same)
			put({ ...now, ...(before && { requestId }), problem: before ?? look });
		// Typed over since, it is named beside the words of the next task.
		else
			put({
				...(now ?? { title: "", assignee: null }),
				requestId: now && !asked ? now.requestId : requestId,
				missed: sent.title.trim() || t("Untitled task"),
			});
	};
	async function keep() {
		if (wait) return;
		setBusy(true);
		const sent = send(chosen?.name ?? null);
		const made = await writes.keep({ ...sent, title: words });
		if (!made || made instanceof MadeBefore) return failed(sent, made);
		saved(sent);
		close();
		toast(t("Kept for later"));
	}
	async function look() {
		if (wait) return;
		if (!words) return setLacks(t("Say what is to be done."));
		if (repeat && !timings(repeat))
			return setLacks(t("Choose when it is to run."));
		setBusy(true);
		const sent = send(chosen?.name ?? null);
		const made = await writes.keep({ ...sent, title: words });
		if (!made || made instanceof MadeBefore) return failed(sent, made);
		saved(sent);
		close();
		toast(t("{name} is looking at it", { name: coordinator }));
	}
	async function start() {
		if (wait) return;
		if (!chosen) return setLacks(t("Choose a knight to start with."));
		if (!words) {
			saved(send(chosen.name));
			return show({ kind: "direct", assignee: chosen.name });
		}
		setBusy(true);
		// Once the task is there the sheet goes, also from under a person who went to another page.
		const sent = send(chosen.name);
		const made = await writes.begin(
			{ ...sent, title: words },
			{ made: () => saved(sent), opened: close },
		);
		if (!made || made instanceof MadeBefore) failed(sent, made);
	}
	// Only one task is made at a time; words for the next can be typed meanwhile.
	const wait = busy || writes.busy.has("create");
	const problem = lacks ?? kept?.problem;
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
					void (checks ? look() : keep());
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
							name={
								checks
									? t("Let {name} suggest", { name: coordinator })
									: t("Nobody yet")
							}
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
				{checks && data.book?.standing && (
					<div className="new-repeat">
						<label>
							<Checkbox
								checked={!!repeat}
								disabled={busy}
								onChange={(event) =>
									edit({
										repeat: event.currentTarget.checked
											? [blankTiming()]
											: undefined,
									})
								}
							/>
							{t("Repeat")}
						</label>
						{repeat && (
							<StandingTimings
								fields={repeat}
								change={(repeat) => {
									if (!busy) edit({ repeat });
								}}
							/>
						)}
					</div>
				)}
				{problem instanceof MadeBefore ? (
					<p role="alert">
						{problem.message}{" "}
						<button
							type="button"
							className="link-button"
							onClick={() => {
								if (kept) put({ ...kept, problem: undefined });
								board.action({
									kind: "open",
									selection: { taskId: problem.task.id },
								});
							}}
						>
							{t("Open that task")}
						</button>
					</p>
				) : (
					problem && <p role="alert">{problem}</p>
				)}
				{kept?.missed !== undefined && (
					<p role="alert">
						{t("“{title}” may not have been saved. Check the task list.", {
							title: kept.missed,
						})}
					</p>
				)}
				{checks && (
					<p className="meta">
						{t(
							"{name} looks for duplicates and drafts the handoff. No knight starts until you confirm it.",
							{ name: coordinator },
						)}
					</p>
				)}
				<div className="new-acts">
					{checks ? (
						<button type="submit" disabled={wait}>
							{wait
								? t("Saving…")
								: t("Have {name} look at it", { name: coordinator })}
						</button>
					) : (
						<>
							<button type="submit" className="secondary" disabled={wait}>
								{t("Keep for later")}
							</button>
							<button
								type="button"
								disabled={wait}
								onClick={() => void start()}
							>
								{wait ? t("Saving…") : t("Start")}
							</button>
						</>
					)}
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
