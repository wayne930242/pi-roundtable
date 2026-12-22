import { useContext } from "react";
import type { PocketTask } from "../../src/api-types.ts";
import { useWaiting } from "../lib/approvals.ts";
import { useCharacters } from "../lib/characters.ts";
import { waitingPlaces } from "../lib/column-rows.ts";
import { useConfig } from "../lib/config.ts";
import { useCharacterStyle } from "../lib/look.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { askingCard, taskState } from "../lib/pocket-actions.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { hrefFor } from "../lib/router.ts";
import { PrimaryStatus } from "../lib/task-status.ts";
import { taskWords } from "../lib/task-view.ts";
import { nextWords } from "../lib/task-words.ts";
import { Character } from "./character.tsx";
import { Icon } from "./icons.tsx";

/** A knight's face, small enough to stand in a line. */
export function Face({ name, size }: { name: string; size: number }) {
	const { look } = useCharacterStyle();
	return (
		<Character
			name={name}
			spec={useCharacters()[name]}
			look={look}
			size={size}
			live={false}
		/>
	);
}

/** What became of the note: who has its task, and how far it is. */
export function TaskChip({ task, link }: { task: PocketTask; link?: boolean }) {
	const { timeZone } = useConfig();
	const cards = useContext(PrimaryStatus);
	const state = taskState(task, cards ?? []);
	const approval = waitingPlaces(useWaiting()).tasks.get(task.id);
	// What asks for the person is opened where it asks.
	const asks =
		approval?.conversation ?? askingCard(task, cards ?? [])?.conversationId;
	const inside = (
		<>
			{task.assignee ? (
				<Face name={task.assignee} size={20} />
			) : (
				<Icon name="list" size={14} />
			)}
			{taskWords({
				...task,
				state,
				approval: !!approval,
				next: nextWords(task, timeZone),
			})}
		</>
	);
	return link ? (
		<a
			className="pocket-chip"
			data-state={state}
			href={hrefFor("tasks", asks ?? `task:${task.id}`)}
			title={task.title}
		>
			{inside}
		</a>
	) : (
		<span className="pocket-chip" data-state={state}>
			{inside}
		</span>
	);
}

/** Who writes along with the person, and what of it waits for an answer. */
export function KnightWords({
	knight,
	count,
}: {
	knight: string;
	count: number;
}) {
	return (
		<>
			<Face name={knight} size={20} />
			{count
				? plural(count, "{count} suggestion", "{count} suggestions")
				: t("Writing along")}
		</>
	);
}

/** Where a note stands that is not saved yet, in the words the editor and its card share. */
export function standing({ state, kept }: Paper): string {
	switch (state) {
		case "saved":
			return t("All saved");
		case "saving":
			return t("Saving…");
		case "refused":
			return t("Too long to save");
		case "clash":
			return t("Two versions");
		case "unsent":
			return kept
				? t("Waiting to be sent")
				: t("Not sent, and lost if you close the page");
	}
}
