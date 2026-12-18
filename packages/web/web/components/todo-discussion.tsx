import { useState } from "react";
import type { TaskTodoCommentView } from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { plural, translate as t } from "../lib/messages.ts";
import type { useTodoRecord } from "../lib/todo-reads.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { useKnight } from "./campaign-history.tsx";
import { TaskPortrait } from "./task-index.tsx";

export function TodoUnavailable() {
	return <p role="alert">{t("To-dos unavailable. Refresh to try again.")}</p>;
}

function Comment({ note }: { note: TaskTodoCommentView }) {
	const { timeZone } = useConfig();
	const knight = useKnight(note.agent);
	return (
		<div
			className="campaign-message"
			data-from={note.agent === null ? "you" : "knight"}
		>
			{note.agent !== null && <TaskPortrait agent={knight} size={26} />}
			<div>
				<small>
					{note.agent === null ? t("You") : knight.name} ·{" "}
					<time dateTime={note.at}>{when(note.at, timeZone)}</time>
				</small>
				<div className="work-text">{note.text}</div>
			</div>
		</div>
	);
}

export function Discussion({
	detail,
	completed = false,
}: {
	detail: ReturnType<typeof useTodoRecord>;
	completed?: boolean;
}) {
	const { comments, stream, item } = detail;
	const phone = useHandoff()?.phone;
	const [expanded, expand] = useState(!completed);
	const count = stream.more ? item?.commentCount : comments.length;
	const visible = expanded ? comments : comments.slice(phone ? -2 : -1);
	return (
		<section className="todo-discussion">
			<header>
				<strong>
					{t("Discussion")} {count}
				</strong>
				<small>
					{completed
						? t("Original access rules apply")
						: !stream.more &&
							comments[0] &&
							t("Started with the first comment")}
				</small>
			</header>
			{stream.more && expanded && (
				<button
					className="secondary"
					type="button"
					disabled={stream.busy}
					onClick={() => void stream.advance()}
				>
					{t("Load earlier comments")}
				</button>
			)}
			{visible.map((note) => (
				<Comment key={note.id} note={note} />
			))}
			{!comments.length && (
				<p>
					{completed
						? t("No comments yet")
						: t("The first comment starts this discussion.")}
				</p>
			)}
			{!expanded && (stream.more || visible.length < comments.length) && (
				<button
					type="button"
					className="secondary"
					onClick={() => expand(true)}
				>
					{phone && !stream.more
						? plural(
								comments.length,
								"Show {count} comment",
								"Show all {count} comments",
							)
						: t("View discussion")}
				</button>
			)}
		</section>
	);
}
