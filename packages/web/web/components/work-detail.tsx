import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { MAX_MESSAGE_CHARS, type RoomMessage } from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { composingKey } from "../lib/ime.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { usePane } from "../lib/pane.ts";
import { useReadReporting } from "../lib/read-reporting.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { taskDirectory } from "../lib/task-board-model.ts";
import type { TaskGrant } from "../lib/task-board-reads.ts";
import { openTeamSheet } from "../lib/team-sheet.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { useWorkHistory } from "../lib/work-history.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import {
	type SegmentLink,
	schedulesOf,
	segmentKey,
	writable,
} from "../lib/work-segment.ts";
import { TextArea } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { Files } from "./message-row.tsx";
import { Sheet } from "./sheet.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { BranchText, BranchTools } from "./work-branch.tsx";
import { ScheduleList, scheduleSummary } from "./work-label.tsx";

export function workAuthor(message: Pick<RoomMessage, "kind" | "author">) {
	return message.kind === "system" && message.author === "Knight"
		? t("Knight")
		: message.author;
}

function Message({
	message,
	zone,
	hit,
	raw,
}: {
	raw: boolean;
	message: RoomMessage;
	zone: string;
	hit: boolean;
}) {
	return (
		<div
			className="work-message"
			data-mid={message.id}
			data-hit={hit || undefined}
			data-owner={message.kind === "owner" || undefined}
		>
			<span>
				{workAuthor(message)} ·{" "}
				<time dateTime={message.at}>{when(message.at, zone)}</time>
			</span>
			{message.delivery === "cancelled" && <strong>{t("Cancelled")}</strong>}
			<BranchText message={message} raw={raw}>
				{message.kind === "agent" ? (
					<MessageMarkdown source={message.text} />
				) : (
					<div className="work-text">{message.text}</div>
				)}
			</BranchText>
			<Files files={message.files} message={message} />
			{!!message.expiredFiles && (
				<p>
					{plural(
						message.expiredFiles,
						"{count} file was removed",
						"{count} files were removed",
					)}
				</p>
			)}
		</div>
	);
}

/** Tells the host how far the person has read, for as long as the room's newest part is on show. */
function Reading(props: {
	room: string;
	scroller: RefObject<HTMLElement | null>;
}) {
	useReadReporting(props.room, props.scroller);
	return null;
}

export function WorkDetail({
	grant,
	link,
	phone,
}: {
	grant: TaskGrant;
	link: SegmentLink;
	phone: boolean;
}) {
	const { timeZone, panes } = useConfig();
	const board = useWorkVisit()?.memory.board;
	const {
		root,
		page,
		denied,
		forget,
		error,
		refresh,
		moving,
		extend,
		draft,
		edit,
		send,
	} = useWorkHistory(grant, link);
	// Another shell counts nothing unread beside this page, so only a kept one reports it.
	const steady = !!usePane();
	const reports = steady && page && "current" in page && page.current;
	const [menu, setMenu] = useState(false);
	const [raw, setRaw] = useState(false);
	const { kind, room, generation, segment } = link;
	const back = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (phone) back.current?.focus();
	}, [phone]);
	const files = panes.includes("workspace");
	const live = page && "current" in page ? page : undefined;
	const title =
		live?.displayName || board?.titles.get(segmentKey(link)) || t("Archived");
	// The column beside this page draws the knight's own character.
	const book = useHandoff();
	const name = live?.name ?? title;
	const spec =
		steady && book
			? taskDirectory(book).find((rule) => rule.name === name)?.character
			: undefined;
	const schedules = page ? schedulesOf(page) : [];
	const hint = t("Continue “{title}”…", { title });
	const status =
		link.kind === "archive"
			? t("Archived")
			: schedules.length
				? t("Scheduled work")
				: live?.kind === "thread"
					? t("Thread · read-only")
					: live?.current
						? live.kind === "group"
							? t("Group")
							: t("Conversation")
						: t("Earlier conversation");
	return (
		<section className="task-detail work-detail">
			<div className="task-toolbar">
				{phone && (
					<button
						ref={back}
						type="button"
						className="task-return"
						aria-label={t("Back to task board")}
						onClick={() => navigate("tasks")}
					>
						<Icon name="back" />
					</button>
				)}
				{phone && page && <strong className="task-clip">{title}</strong>}
				{page && (
					<BranchTools
						source={{ kind, room, generation, segment }}
						title={title}
						draftKey={segmentKey(link)}
						forget={forget}
						messages={page.messages}
						raw={raw}
						toggle={() => setRaw(!raw)}
					/>
				)}
				{page && (
					<button
						type="button"
						className="icon-button task-menu"
						aria-label={t("Task actions")}
						onClick={() => setMenu(true)}
					>
						<Icon name="more" />
					</button>
				)}
			</div>
			{(error || denied) && (
				<p role="alert">
					{denied
						? t("Task unavailable.")
						: t("Could not load this conversation.")}{" "}
					<button type="button" className="link-button" onClick={refresh}>
						{t("Try again")}
					</button>
				</p>
			)}
			{!page && !error && !denied && <p role="status">{t("Loading…")}</p>}
			{page && (
				<>
					{reports && <Reading room={link.room} scroller={root} />}
					<div ref={root} className="task-content">
						<div className="task-heading">
							<TaskPortrait agent={{ name, spec }} size={phone ? 36 : 64} />
							<div>
								{!phone && <h2>{title}</h2>}
								<span>
									{status}
									{live?.folder && ` · ${live.folder.name}`}
								</span>
							</div>
						</div>
						{!!schedules.length && (
							<details className="work-schedules" open={!phone}>
								<summary>
									<Icon name="schedules" size={18} />{" "}
									{scheduleSummary(schedules, timeZone)}
								</summary>
								<ScheduleList schedules={schedules} />
							</details>
						)}
						{page.more && (
							<button
								type="button"
								disabled={moving}
								className="secondary work-pager"
								onClick={() => void extend("before")}
							>
								{t("Load earlier messages")}
							</button>
						)}
						{page.messages.map((message) => (
							<Message
								key={message.id}
								message={message}
								zone={timeZone}
								hit={message.id === link.message}
								raw={raw}
							/>
						))}
						{page.newer && (
							<button
								type="button"
								disabled={moving}
								className="secondary work-pager"
								onClick={() => void extend("after")}
							>
								{t("Load newer messages")}
							</button>
						)}
					</div>
					<footer className="task-footer">
						{draft?.status === "failed" && (
							<p role="alert">
								{t(
									"Check the conversation before trying again. If the message was not sent, you can use this draft.",
								)}
							</p>
						)}
						{writable(page) ? (
							<>
								<p>
									<Icon name="moon" size={17} />
									{t(
										"Viewing does not wake {name}. Send a message to resume this conversation.",
										{ name: title },
									)}
								</p>
								<form
									className="task-composer"
									onSubmit={(event) => {
										event.preventDefault();
										void send();
									}}
								>
									<TextArea
										aria-label={hint}
										placeholder={hint}
										rows={1}
										maxLength={MAX_MESSAGE_CHARS}
										value={draft?.text ?? ""}
										readOnly={draft?.status === "sending"}
										onChange={(event) => edit(event.currentTarget.value)}
										onKeyDown={(event) => {
											if (
												event.key !== "Enter" ||
												event.shiftKey ||
												composingKey(event.nativeEvent) ||
												(typeof matchMedia === "function" &&
													matchMedia("(pointer: coarse)").matches)
											)
												return;
											event.preventDefault();
											if (!event.repeat) void send();
										}}
									/>
									<button
										type="submit"
										disabled={!draft?.text.trim() || draft.status === "sending"}
									>
										{draft?.status === "sending"
											? t("Sending…")
											: t("Wake and send")}
									</button>
								</form>
							</>
						) : (
							<>
								<p className="work-readonly">
									<Icon name="lock" size={16} />
									{t("Read-only")}
									{link.kind === "archive" && (
										<button
											type="button"
											className="secondary"
											onClick={() => openTeamSheet({ kind: "archive" })}
										>
											{t("Restore")}
										</button>
									)}
								</p>
								{draft && (
									<details>
										<summary>{t("Unsent draft")}</summary>
										<p>{draft.text}</p>
									</details>
								)}
							</>
						)}
					</footer>
					{menu && (
						<Sheet
							title={t("Task actions")}
							open
							onClose={() => setMenu(false)}
						>
							{files && (
								<a className="menu-item menu-link" href={hrefFor("workspace")}>
									<Icon name="file" />
									{t("Files")}
								</a>
							)}
							<button
								className="menu-item menu-link"
								type="button"
								onClick={() => {
									setMenu(false);
									refresh();
								}}
							>
								<Icon name="refresh" />
								{t("Refresh tasks")}
							</button>
						</Sheet>
					)}
				</>
			)}
		</section>
	);
}
