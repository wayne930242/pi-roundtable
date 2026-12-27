import { memo } from "react";
import { previewRows } from "../../src/pocket/preview.ts";
import { openMenu } from "../lib/action-menu.ts";
import { useCardSwipe } from "../lib/card-swipe.ts";
import { useLongPress } from "../lib/long-press.ts";
import { translate as t } from "../lib/messages.ts";
import { paperMenu, putAway } from "../lib/pocket-actions.ts";
import type { PocketBook } from "../lib/pocket-book.ts";
import type { Paper } from "../lib/pocket-paper.ts";
import { hrefFor } from "../lib/router.ts";
import { Icon } from "./icons.tsx";
import { KnightWords, standing, TaskChip } from "./pocket-chip.tsx";
import { VaultPreview } from "./vault-preview.tsx";

function Preview({ paper }: { paper: Paper }) {
	if (paper.vault)
		return <VaultPreview title={paper.title} vault={paper.vault} />;
	const { rows, left } = previewRows(paper.body);
	if (!paper.title.trim() && !rows.length)
		return <p className="pocket-faint">{t("Empty note")}</p>;
	return (
		<>
			{paper.title.trim() ? <h3>{paper.title}</h3> : null}
			{rows.map((row, at) => {
				// biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the text, and holds no state
				if (row.kind === "text") return <p key={at}>{row.text}</p>;
				if (row.kind === "check")
					return (
						<p
							// biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the text, and holds no state
							key={at}
							className="pocket-row"
							data-done={row.done || undefined}
						>
							<i className="pocket-tick" aria-hidden="true">
								{row.done ? <Icon name="check" size={11} /> : null}
							</i>
							<span>{row.text}</span>
						</p>
					);
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the text, and holds no state
					<p key={at} className="pocket-faint">
						<Icon name="overview" size={14} />
						{t("Drawing or code")}
					</p>
				);
			})}
			{left ? (
				<p className="pocket-faint">
					{t("{count} more lines", { count: left })}
				</p>
			) : null}
		</>
	);
}

/** One paper on the wall: it opens, a finger throws it aside, and a hold or the Menu key offers the rest. */
export const PocketCard = memo(function PocketCard({
	book,
	paper,
	open,
	makeTask,
}: {
	book: PocketBook;
	paper: Paper;
	/** It is the one being written in, beside the wall. */
	open: boolean;
	makeTask(id: string): void;
}) {
	const { id, archived } = paper;
	const swipe = useCardSwipe(archived ? undefined : () => putAway(book, id));
	const press = useLongPress(({ at, via, source }) => {
		swipe.rest(source);
		openMenu({
			title: paper.title.trim() || t("Note"),
			items: paperMenu(book, paper, () => makeTask(id)),
			at,
			via,
			source,
		});
	});
	return (
		<li className="pocket-item" data-note={id} data-paper={paper.color}>
			<div className="pocket-slip">
				<a
					{...press}
					className="pocket-card"
					href={hrefFor("pocket", id)}
					aria-current={open ? "true" : undefined}
					draggable={false}
					onPointerDown={(event) => {
						press.onPointerDown(event);
						swipe.onPointerDown(event);
					}}
					onPointerMove={(event) => {
						press.onPointerMove(event);
						swipe.onPointerMove(event);
					}}
					onPointerUp={(event) => {
						press.onPointerUp(event);
						swipe.onPointerUp(event);
					}}
					onPointerCancel={(event) => {
						press.onPointerCancel(event);
						swipe.onPointerCancel(event);
					}}
					onClickCapture={(event) => {
						press.onClickCapture(event);
						swipe.onClickCapture(event);
					}}
				>
					{paper.pinned ? (
						<Icon
							name="pin"
							size={16}
							className="pocket-pin"
							role="img"
							aria-hidden={false}
							aria-label={t("Pinned")}
						/>
					) : null}
					<Preview paper={paper} />
					{paper.tasks.map((task) => (
						<TaskChip key={task.id} task={task} />
					))}
					{paper.knight ? (
						<span className="pocket-chip">
							<KnightWords
								knight={paper.knight}
								count={paper.suggestions.length}
							/>
						</span>
					) : null}
					{paper.state === "saved" || paper.state === "saving" ? null : (
						<span className="pocket-unsent" data-state={paper.state}>
							{standing(paper)}
						</span>
					)}
				</a>
				{archived ? (
					<button
						type="button"
						className="secondary pocket-restore"
						onClick={() => book.restore(id)}
					>
						<Icon name="refresh" size={16} />
						{t("Restore")}
					</button>
				) : null}
			</div>
		</li>
	);
});
