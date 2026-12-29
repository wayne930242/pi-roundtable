// What a row's menu asks to have drawn over the task column: a question before something that is hard
// to undo, a schedule list, or a form of a task. It stands beside the list, so it stays when the row
// it was asked from leaves.

import { useRef } from "react";
import { listPreview } from "../../src/list-preview.ts";
import { useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { stamp } from "../lib/format.ts";
import {
	archiveConversation,
	changeTask,
	deleteSegment,
	deleteTask,
	endRoomStanding,
	endTaskStanding,
	type MenuHost,
} from "../lib/menu-acts.ts";
import type { ColumnAsk } from "../lib/menu-column.ts";
import { translate as t } from "../lib/messages.ts";
import { listedCoordinatorName } from "../lib/primary-chat.ts";
import type { useTaskBook } from "../lib/task-board-reads.ts";
import { RoomSchedules, TaskTimings } from "./column-schedules.tsx";
import { Confirm } from "./confirm.tsx";
import { TaskActions } from "./task-actions.tsx";

type Ask<K extends ColumnAsk["kind"]> = Extract<ColumnAsk, { kind: K }>;

function ArchiveTalk({ ask, ...props }: Shown<"archive-talk">) {
	return (
		<Confirm
			open={props.open}
			title={t("Archive this conversation with {name}?", { name: ask.name })}
			confirmLabel={t("Archive")}
			onClose={props.onClose}
			onConfirm={() => archiveConversation(props.host, ask.room)}
		>
			<p>
				{t(
					"The conversation is archived. Memory and schedules are kept, and the next message begins a new one.",
				)}
			</p>
		</Confirm>
	);
}

function EndRoom({ ask, ...props }: Shown<"end-room">) {
	const count = ask.schedules.length;
	return (
		<Confirm
			open={props.open}
			title={t("End standing?")}
			confirmLabel={t("End standing")}
			tone="danger"
			onClose={props.onClose}
			onConfirm={() => endRoomStanding(props.host, ask.schedules)}
		>
			<p>
				{count === 1
					? t("This cancels the {count} schedule of {name}.", {
							count,
							name: ask.name,
						})
					: t("This cancels all {count} schedules of {name}.", {
							count,
							name: ask.name,
						})}
			</p>
			{ask.stays && (
				<p>
					{ask.stays === "recent"
						? t("The conversation stays and moves to Recent conversations.")
						: t("The conversation stays and moves to Past and archived.")}
				</p>
			)}
		</Confirm>
	);
}

function EndTask({ ask, ...props }: Shown<"end-task">) {
	const count = ask.view.schedules.length;
	return (
		<Confirm
			open={props.open}
			title={t("End standing?")}
			confirmLabel={t("End standing")}
			tone="danger"
			onClose={props.onClose}
			onConfirm={() => endTaskStanding(props.host, ask.task, ask.view)}
		>
			<p>
				{count === 0
					? t(
							"This marks “{name}” completed. A standing task cannot become an ordinary task again.",
							{ name: ask.name },
						)
					: count === 1
						? t(
								"This removes the {count} schedule of “{name}” and then marks the task completed. A standing task cannot become an ordinary task again.",
								{ count, name: ask.name },
							)
						: t(
								"This removes all {count} schedules of “{name}” and then marks the task completed. A standing task cannot become an ordinary task again.",
								{ count, name: ask.name },
							)}
			</p>
		</Confirm>
	);
}

function Delete({
	ask,
	closed,
	...props
}: Shown<"delete-task" | "delete-segment"> & { closed(key: string): void }) {
	const { timeZone } = useConfig();
	return (
		<Confirm
			open={props.open}
			title={t("Delete for good?")}
			confirmLabel={t("Delete for good")}
			tone="danger"
			onClose={props.onClose}
			onConfirm={async () => {
				const gone =
					ask.kind === "delete-task"
						? await deleteTask(props.host, ask.task)
						: await deleteSegment(props.host, ask.segment);
				if (gone) closed(ask.key);
			}}
		>
			{ask.kind === "delete-task" ? (
				<p>
					{t("“{name}” is removed for good. This cannot be undone.", {
						name: ask.name,
					})}
				</p>
			) : (
				<>
					<p>
						{t(
							"The conversation with {name} from {when} is removed for good. This cannot be undone.",
							{ name: ask.name, when: stamp(ask.at, timeZone) },
						)}
					</p>
					<blockquote>{listPreview(ask.preview)}</blockquote>
				</>
			)}
		</Confirm>
	);
}

type Shown<K extends ColumnAsk["kind"]> = {
	ask: Ask<K>;
	open: boolean;
	host: MenuHost;
	onClose(): void;
};

function Form({
	ask,
	data,
	host,
	onClose,
}: {
	ask: Ask<"form">;
	data: ReturnType<typeof useTaskBook>;
	host: MenuHost;
	onClose(): void;
}) {
	const config = useConfig();
	const mainLabel = useSelector((state) =>
		config.app?.legacyNavigation
			? t("Back")
			: listedCoordinatorName(state) || t("Back"),
	);
	const task =
		data.book?.tasks.find((one) => one.id === ask.task.id) ?? ask.task;
	return (
		<TaskActions
			key={`${task.id}:${ask.mode}`}
			mode={ask.mode}
			task={task}
			suspended={data.checking}
			mainLabel={mainLabel}
			rules={data.book?.rules ?? []}
			change={(input) => changeTask(host, task, input.change)}
			onClose={onClose}
		/>
	);
}

export function ColumnDialogs({
	ask,
	data,
	host,
	onClose,
	closed,
}: {
	ask: ColumnAsk | undefined;
	data: ReturnType<typeof useTaskBook>;
	host: MenuHost;
	onClose(): void;
	/** A row is gone for good, so its open page closes. */
	closed(key: string): void;
}) {
	// The last one stays drawn while its sheet slides away.
	const last = useRef<ColumnAsk>(undefined);
	if (ask) last.current = ask;
	const shown = last.current;
	if (!shown) return null;
	const common = { open: ask !== undefined, host, onClose };
	switch (shown.kind) {
		case "archive-talk":
			return <ArchiveTalk ask={shown} {...common} />;
		case "end-room":
			return <EndRoom ask={shown} {...common} />;
		case "end-task":
			return <EndTask ask={shown} {...common} />;
		case "delete-task":
		case "delete-segment":
			return <Delete ask={shown} closed={closed} {...common} />;
		case "schedules":
			return <RoomSchedules key={shown.room} room={shown.room} {...common} />;
		case "timings":
			return (
				<TaskTimings
					key={shown.task.id}
					task={
						data.book?.tasks.find((one) => one.id === shown.task.id) ??
						shown.task
					}
					{...common}
				/>
			);
		case "form":
			return ask ? (
				<Form ask={shown} data={data} host={host} onClose={onClose} />
			) : null;
	}
}
