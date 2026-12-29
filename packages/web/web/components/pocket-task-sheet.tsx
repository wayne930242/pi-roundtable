import { type KeyboardEvent, type RefObject, useId, useState } from "react";
import { previewRows } from "../../src/pocket/preview.ts";
import { messageOf } from "../lib/api.ts";
import { useSelector } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import { onScreen } from "../lib/pane.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import { seal } from "../lib/pocket-seal.ts";
import { startTask } from "../lib/pocket-start.ts";
import {
	conversationEntries,
	listedCoordinatorName,
} from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { useCoordinatorName } from "../lib/task-check.ts";
import { toast } from "../lib/toast.ts";
import { TextField } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { useKnights } from "./knight-picker.tsx";
import { Face } from "./pocket-chip.tsx";
import { Sheet } from "./sheet.tsx";

/** How long the sheet takes to slide away; the seal is pressed on a paper that can be seen. */
const AWAY_MS = 230;
const NAME_LENGTH = 60;

/** What the task is called before the person says otherwise: the note's title, or how it begins. */
function nameOf(title: string, body: string): string {
	if (title.trim()) return title.trim();
	const first = previewRows(body).rows.find((row) => row.kind !== "block");
	return [...(first?.text ?? "")].slice(0, NAME_LENGTH).join("");
}

/** Hands a note to a knight: what to call the task, who takes it, and whether it begins now. */
export function PocketTaskSheet({
	book,
	id,
	paper,
	onClose,
}: {
	book: PocketBook;
	id: string;
	/** The open paper the seal is pressed on; else it is the note's card. */
	paper?: RefObject<HTMLElement | null>;
	onClose(): void;
}) {
	const note = book.paper(id);
	const [title, setTitle] = useState(() =>
		nameOf(note?.title ?? "", note?.body ?? ""),
	);
	const [knight, setKnight] = useState<string | null>(null);
	const [problem, setProblem] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [open, setOpen] = useState(true);
	// Pressed again after a lost answer, the same request makes no second task.
	const [requestId] = useState(() => crypto.randomUUID());
	const who = useId();
	const fixed = useSelector(conversationEntries).map((view) => view.name);
	const knights = useKnights().filter((one) => !fixed.includes(one.name));
	const host = useSelector(listedCoordinatorName) ?? "";
	const { checks } = book.server;
	const coordinator = useCoordinatorName();

	const make = async (start: boolean) => {
		if (busy) return;
		if (!title.trim()) return setProblem(t("Give the task a title."));
		if (start && !knight) return setProblem(t("Choose a knight to start."));
		setProblem(undefined);
		setBusy(true);
		try {
			const task = await book.makeTask(id, {
				requestId,
				title: title.trim(),
				assignee: knight,
			});
			// The task is made, and a second press here would only find the same one again, for the
			// knight chosen first: from now on it is started on its own page.
			const see = {
				label: t("See the task"),
				run: () => navigate("tasks", `task:${task.id}`),
			};
			let told = false;
			const idle = () => {
				told = true;
				toast(
					t("The knight could not start. Open the task to try again."),
					"danger",
					see,
				);
			};
			const begun =
				!start ||
				(task.assignee === knight &&
					(await startTask(book.owner, task.id, idle).then(
						() => true,
						() => false,
					)));
			const name = knights.find((one) => one.name === knight)?.displayName;
			setOpen(false);
			setTimeout(() => {
				if (!begun) {
					idle();
					return onClose();
				}
				seal(
					paper?.current ?? onScreen(`[data-note="${id}"] .pocket-card`),
					[...host][0]?.toUpperCase() ?? "✓",
					() =>
						!told &&
						toast(
							checks
								? t("{name} is looking at it", { name: coordinator })
								: start && name
									? t("Handed to {name}", { name })
									: t("Kept with the tasks for later"),
							"info",
							see,
						),
				);
				onClose();
			}, AWAY_MS);
		} catch (failure) {
			setProblem(messageOf(failure));
			setBusy(false);
		}
	};

	const nobody = checks
		? t("Let {name} suggest", { name: coordinator })
		: t("Nobody yet");
	const choices = [{ name: null, label: nobody }].concat(
		knights.map(({ name, displayName }) => ({
			name: name as never,
			label: displayName,
		})),
	);
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const by = /^Arrow(Right|Down)$/.test(event.key)
			? 1
			: /^Arrow(Left|Up)$/.test(event.key)
				? -1
				: 0;
		if (!by) return;
		event.preventDefault();
		const at = choices.findIndex((one) => one.name === knight);
		const next = (at + by + choices.length) % choices.length;
		setKnight(choices[next]?.name ?? null);
		event.currentTarget
			.querySelectorAll<HTMLElement>('[role="radio"]')
			[next]?.focus();
	};

	return (
		<Sheet
			open={open}
			title={t("Make the note a task")}
			holdsWords
			onClose={() => {
				if (!busy) onClose();
			}}
		>
			<form
				className="pocket-make"
				onSubmit={(event) => {
					event.preventDefault();
					make(!checks && knight !== null);
				}}
			>
				<label>
					{t("What is to be done")}
					<TextField
						value={title}
						onChange={(event) => setTitle(event.currentTarget.value)}
					/>
				</label>
				<span id={who}>{t("Who takes it")}</span>
				<div
					className="pocket-knights"
					role="radiogroup"
					aria-labelledby={who}
					onKeyDown={onKeyDown}
				>
					{choices.map(({ name, label }) => (
						// biome-ignore lint/a11y/useSemanticElements: a face to press; the arrows move among them as among radio buttons
						<button
							key={name ?? ""}
							type="button"
							role="radio"
							aria-checked={name === knight}
							tabIndex={name === knight ? 0 : -1}
							onClick={() => {
								setKnight(name);
								setProblem(undefined);
							}}
						>
							{name ? (
								<Face name={name} size={40} />
							) : (
								<span className="pocket-nobody">
									<Icon name="plus" />
								</span>
							)}
							<span>{label}</span>
						</button>
					))}
				</div>
				<p className="meta">
					{checks
						? t(
								"{name} reads what the note says and drafts the handoff. No knight starts until you confirm it.",
								{ name: coordinator },
							)
						: t("What the note says goes to the knight with it.")}
				</p>
				{problem ? <p role="alert">{problem}</p> : null}
				<div className="pocket-make-actions">
					{checks ? (
						<button type="submit" disabled={busy}>
							{busy
								? t("Sending…")
								: t("Have {name} look at it", { name: coordinator })}
						</button>
					) : (
						<>
							<button
								type="button"
								className="secondary"
								disabled={busy}
								onClick={() => make(false)}
							>
								{t("Keep for later")}
							</button>
							<button type="button" disabled={busy} onClick={() => make(true)}>
								{busy ? t("Sending…") : t("Start")}
							</button>
						</>
					)}
				</div>
			</form>
		</Sheet>
	);
}
