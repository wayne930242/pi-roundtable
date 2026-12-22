import { type ComponentProps, useEffect, useState } from "react";
import { messageOf } from "../lib/api.ts";
import { translate as t } from "../lib/messages.ts";
import { usePocket } from "../lib/pocket-live.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { toast } from "../lib/toast.ts";
import { Icon } from "./icons.tsx";
import "../lib/pocket-icons.ts";
import { installPocketStyle } from "../lib/pocket-style.ts";
import { OverviewTabs } from "./standing-overview.tsx";

/** What stands under a task's heading: the notes it came from, then its tabs. */
export function TaskTop(props: ComponentProps<typeof OverviewTabs>) {
	return (
		<>
			<TaskNotes task={props.task.id} made={props.task.createdAt} />
			<OverviewTabs {...props} />
		</>
	);
}

/** The notes of a task, each a way to its paper: the one it was made from, and those made from it. */
export function TaskNotes({ task, made }: { task: string; made: string }) {
	installPocketStyle();
	const book = usePocket();
	useEffect(() => {
		book?.aboutTask(task).catch(() => undefined);
	}, [book, task]);
	const notes = book?.notesOf(task) ?? [];
	return notes.length ? (
		<p className="pocket-origins">
			{notes.map(({ id, title, color, createdAt }) => (
				<a
					key={id}
					className="pocket-from"
					data-paper={color}
					href={hrefFor("pocket", id)}
					title={title}
				>
					<Icon name="paper" size={16} />
					{Date.parse(createdAt) <= Date.parse(made)
						? t("From a note")
						: t("Made into a note")}
				</a>
			))}
		</p>
	) : null;
}

/** The task menu's way to a note of its own. */
export function NoteFromTask({
	task,
	done,
	icon,
}: {
	task: string;
	done(): void;
	icon?: boolean;
}) {
	const book = usePocket();
	const [requestId] = useState(() => crypto.randomUUID());
	const [busy, setBusy] = useState(false);
	if (!book) return null;
	return (
		<button
			type="button"
			className={icon ? undefined : "secondary"}
			disabled={busy}
			onClick={() => {
				setBusy(true);
				book.fromTask({ requestId, taskId: task }).then(
					(id) => {
						done();
						toast(t("Kept as a note"), "info", {
							label: t("Open the note"),
							run: () => navigate("pocket", id),
						});
					},
					(failure) => {
						setBusy(false);
						toast(messageOf(failure), "danger");
					},
				);
			}}
		>
			{icon && <Icon name="paper" size={20} />}
			{t("Make it a note")}
		</button>
	);
}
