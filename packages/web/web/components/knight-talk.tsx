import {
	type ReactNode,
	type RefObject,
	useMemo,
	useRef,
	useState,
} from "react";
import { MAX_MESSAGE_CHARS, type RoomMessage } from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { usePageBack } from "../lib/page-back.ts";
import { useReadReporting } from "../lib/read-reporting.ts";
import { ReaderContext, useReader } from "../lib/reply-jump.ts";
import { hrefFor } from "../lib/router.ts";
import { useFocusBack, useSheetAt } from "../lib/sheet-at.ts";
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
import type { Branch } from "./handoff-editor.tsx";
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { Files, RepliedTo } from "./message-row.tsx";
import { PageLead } from "./page-lead.tsx";
import { MenuGroup, MenuLink, MenuRow, PageMenu } from "./page-menu.tsx";
import { TalkComposer } from "./talk-composer.tsx";
import { type Turn, Turns } from "./turns.tsx";
import { BranchText, picked, useBranch } from "./work-branch.tsx";
import { workAuthor } from "./work-detail.tsx";
import { ScheduleFold } from "./work-label.tsx";

/** How near its start or its end the conversation reads on by itself. */
const NEAR = 400;
const NONE: readonly RoomMessage[] = [];

/** Tells the host how far the person has read, while the room's newest part is on show. */
function Reading(props: {
	room: string;
	scroller: RefObject<HTMLElement | null>;
}) {
	useReadReporting(props.room, props.scroller);
	return null;
}

function bodyOf(message: RoomMessage, raw: boolean): ReactNode {
	return (
		<>
			{message.delivery === "cancelled" && (
				<small className="turn-tag">{t("Cancelled")}</small>
			)}
			<RepliedTo reply={message.replyTo} />
			<BranchText message={message} raw={raw}>
				{message.text && <MessageMarkdown source={message.text} />}
			</BranchText>
			<Files files={message.files} message={message} />
			{!!message.expiredFiles && (
				<small>
					{plural(
						message.expiredFiles,
						"{count} file was removed",
						"{count} files were removed",
					)}
				</small>
			)}
		</>
	);
}

/** A knight's own conversation opened from the column: the head and the messages of a task's page. */
export function KnightTalk({
	grant,
	link,
	phone,
	address,
}: {
	grant: TaskGrant;
	link: SegmentLink;
	phone: boolean;
	/** None while the list lies over it. */
	address: string | undefined;
}) {
	const { panes } = useConfig();
	const board = useWorkVisit()?.memory.board;
	const history = useWorkHistory(grant, link);
	const { root, page, denied, error, refresh, moving, extend, draft } = history;
	const me = useSelector((state) => state.principal?.id);
	const back = usePageBack();
	const [menu, setMenu] = useSheetAt(address);
	const menuButton = useRef<HTMLButtonElement>(null);
	useFocusBack(menuButton, menu);
	const [raw, setRaw] = useState(false);
	const taken = useRef<Branch["selection"]>(undefined);
	const { kind, room, generation, segment } = link;
	const live = page && "current" in page ? page : undefined;
	const title =
		live?.displayName || board?.titles.get(segmentKey(link)) || t("Archived");
	const book = useHandoff();
	const rules = book ? taskDirectory(book) : [];
	const face = (name: string) => ({
		name,
		spec: rules.find((rule) => rule.name === name)?.character,
	});
	const agent = face(live?.name ?? title);
	const schedules = page ? schedulesOf(page) : [];
	const status =
		kind === "archive"
			? t("Archived")
			: schedules.length
				? t("Scheduled work")
				: live?.kind === "thread"
					? t("Thread · read-only")
					: live && !live.current
						? t("Earlier conversation")
						: live?.kind === "group"
							? t("Group")
							: t("Conversation");
	const messages: readonly RoomMessage[] = page?.messages ?? NONE;
	const faces = JSON.stringify(
		rules.map((rule) => [rule.name, rule.character]),
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `faces` stands for the knights' names and looks
	const turns = useMemo(
		() =>
			messages.map(
				(message): Turn => ({
					id: String(message.id),
					// A message kept without its author is the person's own, who alone reads this list.
					kind:
						message.kind === "owner" &&
						(message.principalId === undefined || message.principalId === me)
							? "mine"
							: message.kind === "system"
								? "line"
								: "other",
					author: workAuthor(message),
					...(message.agent && { agent: face(message.agent) }),
					at: message.at,
					hit: message.id === link.message,
					body: bodyOf(message, raw),
				}),
			),
		[messages, raw, me, link.message, faces],
	);
	const branch = useBranch({
		source: { kind, room, generation, segment },
		title,
		draftKey: segmentKey(link),
		forget: history.forget,
		messages: page?.messages,
		partial: page?.more || page?.newer,
	});
	const reader = useReader({
		older: async () => {
			if (moving) return "busy";
			if (page?.more) await extend("before");
			return page?.more === true;
		},
	});
	const run = (then: () => void) => () => {
		setMenu(false);
		then();
	};
	const older = page?.more && !moving;
	return (
		<section
			className="task-detail work-detail task-page"
			data-primary=""
			aria-label={title}
		>
			<PageLead
				back={phone ? back : undefined}
				agent={agent}
				title={title}
				note={[status, live?.folder?.name].filter(Boolean).join(" · ")}
				{...(page && {
					menu: {
						ref: menuButton,
						hold: (button: HTMLElement) => {
							taken.current = picked(button, messages);
						},
						open: () => setMenu(true),
					},
				})}
			/>
			{!!schedules.length && <ScheduleFold schedules={schedules} />}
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
			<div className="talk">
				{live?.current && <Reading room={room} scroller={root} />}
				<div
					ref={root}
					className="room-scroll"
					onScroll={({ currentTarget: box }) => {
						if (older && box.scrollTop < NEAR) void extend("before");
					}}
				>
					<div className="room-content turns">
						{!page && !error && !denied && (
							<p className="talk-wait" role="status">
								{t("Loading…")}
							</p>
						)}
						{page?.more && (
							<button
								type="button"
								disabled={moving}
								className="link-button older"
								onClick={() => void extend("before")}
							>
								{t("Load earlier messages")}
							</button>
						)}
						{page && (
							<ReaderContext.Provider value={reader}>
								<Turns turns={turns} />
							</ReaderContext.Provider>
						)}
						{page?.newer && (
							<button
								type="button"
								disabled={moving}
								className="link-button older"
								onClick={() => void extend("after")}
							>
								{t("Load newer messages")}
							</button>
						)}
					</div>
				</div>
			</div>
			{page &&
				(writable(page) ? (
					<TalkComposer
						hint={t("Go on…")}
						draft={draft}
						edit={history.edit}
						send={() => void history.send()}
						maxLength={MAX_MESSAGE_CHARS}
					/>
				) : (
					<div className="talk-foot">
						<Icon name="lock" size={16} /> {t("Read-only")}{" "}
						{kind === "archive" && (
							<button
								type="button"
								className="secondary"
								onClick={() => openTeamSheet({ kind: "archive" })}
							>
								{t("Restore")}
							</button>
						)}
						{draft && (
							<details>
								<summary>{t("Unsent draft")}</summary>
								<p>{draft.text}</p>
							</details>
						)}
					</div>
				))}
			{menu && (
				<PageMenu close={() => setMenu(false)}>
					<MenuGroup name={t("Conversation")}>
						{branch && (
							<MenuRow
								icon="branch"
								run={run(() => branch.open(taken.current))}
							>
								{t("Create branch task")}
							</MenuRow>
						)}
						{!!messages.length && (
							<MenuRow icon="notes" pressed={raw} run={run(() => setRaw(!raw))}>
								{t("Select original text")}
							</MenuRow>
						)}
						<MenuRow icon="refresh" run={run(refresh)}>
							{t("Refresh conversation")}
						</MenuRow>
					</MenuGroup>
					{panes.includes("workspace") && (
						<MenuGroup name={t("Files and links")}>
							<MenuLink icon="file" href={hrefFor("workspace")}>
								{t("Files")}
							</MenuLink>
						</MenuGroup>
					)}
				</PageMenu>
			)}
			{address !== undefined && page && branch?.form}
		</section>
	);
}
