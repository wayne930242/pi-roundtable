import { lazy, Suspense, useContext, useRef, useState } from "react";
import type { NavItem } from "../app-chrome.tsx";
import { Composer } from "../components/composer.tsx";
import { EntrySwitch } from "../components/entry-switch.tsx";
import { Icon } from "../components/icons.tsx";
import { ModeBanner } from "../components/mode-banner.tsx";
import { ModeLine } from "../components/mode-line.tsx";
import { RoomChat } from "../components/room-chat.tsx";
import { RoomLead } from "../components/room-lead.tsx";
import { Empty, Loading } from "../components/states.tsx";
import { RoomSwitcher, useSwitcher } from "../components/switcher.tsx";
import { WaitingButton } from "../components/waiting-button.tsx";
import { useEntryWebhook } from "../components/webhook-button.tsx";
import { WorkLinks } from "../components/work-menu.tsx";
import { useSelector } from "../lib/app-store.ts";
import { useAccentStyle } from "../lib/characters.ts";
import { useConfig } from "../lib/config.ts";
import { chatsHome } from "../lib/home-mode.ts";
import { useMedia } from "../lib/media.ts";
import { withoutLeadingAiMention } from "../lib/mention.ts";
import { translate as t } from "../lib/messages.ts";
import { usePane, useRoomFocus } from "../lib/pane.ts";
import { installPrimaryStyle } from "../lib/primary-style.ts";
import { useRoomAccess } from "../lib/room-access.ts";
import { useRoomCommands } from "../lib/room-commands.ts";
import { askRoomConfirm } from "../lib/room-confirm.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { useConnection } from "../lib/socket.ts";
import { PrimaryStatus } from "../lib/task-status.ts";
import { useWorkVisit } from "../lib/work-return.ts";

// A group room is a council: its view, with the round table's drawing, is read only when one opens.
const CouncilView = lazy(() =>
	import("../components/council-view.tsx").then((m) => ({
		default: m.CouncilView,
	})),
);

// The composer's @AI switch, and the styles it brings, are read only in a room that takes notes.
const ModeToggle = lazy(() =>
	import("../components/mode-toggle.tsx").then((m) => ({
		default: m.ModeToggle,
	})),
);

// The control for a room's threads is read only where the home is the chat list.
const RoomThreadsButton = lazy(() =>
	import("../components/room-threads.tsx").then((m) => ({
		default: m.RoomThreadsButton,
	})),
);

const EntrySchedules = lazy(() => import("../components/entry-schedules.tsx"));
const PocketButton = lazy(() => import("../components/pocket-button.tsx"));

// The room's menu is read only when it is opened.
const RoomMenu = lazy(() =>
	import("../components/room-menu.tsx").then((m) => ({ default: m.RoomMenu })),
);

export function RoomPage({
	roomKey,
	primary,
}: {
	roomKey: string;
	primary?: readonly NavItem[];
}) {
	const pane = usePane();
	const connection = useConnection();
	const config = useConfig();
	const workspace = !!primary && config.app?.taskWorkspace === true;
	const tasks = useContext(PrimaryStatus);
	if (primary || pane) installPrimaryStyle();
	const room = useSelector((state) => state.rooms[roomKey]);
	const open = useSelector((state) => state.connection === "open");
	const limits = useSelector((state) => state.limits);
	const view = room?.view;
	const commands = useRoomCommands(
		roomKey,
		view?.displayName ?? roomKey,
		view?.kind === "agent" && !view.readOnly,
	);
	// A dispatch thread has no character of its own; it wears its parent room's.
	const parentView = useSelector(
		(state) => (view?.parent ? state.rooms[view.parent]?.view : undefined),
		view?.parent,
	);
	const character = view?.character ?? parentView?.character;
	const accent = useAccentStyle(character);
	const [menu, setMenu] = useState(false);
	/** The menu has been opened once, so its code is wanted. */
	const [menuOpened, setMenuOpened] = useState(false);
	const [dropped, setDropped] = useState<File[]>();
	/** The room where the person turned @AI off, to leave notes; every room opens with it on. */
	const [noting, setNoting] = useState<string>();
	/** The person typed `@AI` at the start of the box: where notes are on offer, the message goes to the agent whatever the switch says. */
	const [addressed, setAddressed] = useState(false);
	const menuButton = useRef<HTMLButtonElement>(null);
	// Beside the room list (wide screens) the room needs no drawer; elsewhere a swipe right brings one.
	const phone = !useMedia("(min-width: 1024px)");
	const switcher = useSwitcher(phone && !pane);
	const webhook = useEntryWebhook(roomKey, phone, menuButton.current, () => {
		setMenu(false);
		setMenuOpened(false);
	});

	// The page shows this room, so its progress streams here.
	useRoomFocus(roomKey);

	const visit = useWorkVisit();
	const work = !!visit;
	const { connects, unknown, rechecked, listed } = useRoomAccess(roomKey);

	const back = hrefFor(work ? "tasks" : "rooms");
	const label = work ? t("Back to task board") : t("Back to rooms");
	if (work && (!listed || (unknown && !rechecked))) return <Loading />;
	if (unknown && rechecked)
		return (
			<section className="room">
				<div className="page">
					<Empty>{t("This room is not available.")}</Empty>
					<a className="back" href={back}>
						{label}
					</a>
				</div>
			</section>
		);

	const name = view?.displayName ?? roomKey;
	const mine = room?.mode;
	const agentName = view?.kind === "agent" ? view.name : undefined;
	const parent = view?.kind === "thread" ? view.parent : undefined;
	// Where more than one person reads the room, a message can be a note for them that the agent does not get.
	const toggled = view?.notes === true;
	const mentioned = toggled && addressed;
	const note = toggled && noting === roomKey && !mentioned;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: dropping files on the room attaches them; the paperclip is the keyboard path
		<section
			className="room"
			data-room={roomKey}
			data-primary={primary || pane ? "" : undefined}
			data-detail={(pane && !primary) || undefined}
			style={accent}
			{...switcher.surface}
			onDragOver={(event) => {
				if (event.dataTransfer.types.includes("Files")) event.preventDefault();
			}}
			onDrop={(event) => {
				if (!event.dataTransfer.files.length) return;
				event.preventDefault();
				setDropped([...event.dataTransfer.files]);
			}}
		>
			{view?.kind === "group" ? (
				<Suspense fallback={<Loading />}>
					<CouncilView
						roomKey={roomKey}
						room={{ drawer: switcher.enabled ? switcher.show : undefined }}
						go={(council) => navigate("room", council.key, { replace: true })}
						incoming={dropped}
						onIncomingTaken={() => setDropped(undefined)}
					/>
				</Suspense>
			) : (
				<>
					<header className="room-head">
						{pane && primary ? (
							<EntrySwitch current={roomKey} muted={view?.muted === true} />
						) : (
							<RoomLead
								roomKey={roomKey}
								name={name}
								view={view}
								parent={parentView}
								character={character}
								typing={room?.typing === true}
								primary={!!primary}
								workspace={workspace}
								back={{ href: back, label }}
								openDrawer={switcher.enabled ? switcher.show : undefined}
							/>
						)}
						{workspace && switcher.enabled && <WaitingButton work="phone" />}
						{workspace &&
							!phone &&
							open &&
							config.panes.includes("schedules") && (
								<Suspense fallback={null}>
									<EntrySchedules key={connects} room={roomKey} />
								</Suspense>
							)}
						{workspace && webhook.button}
						{pane && primary && !phone && config.app?.pocket ? (
							<Suspense fallback={null}>
								<PocketButton />
							</Suspense>
						) : null}
						{primary || pane ? null : <WaitingButton />}
						{!primary && chatsHome() ? (
							<Suspense fallback={null}>
								<RoomThreadsButton room={roomKey} />
							</Suspense>
						) : null}
						<button
							ref={menuButton}
							type="button"
							className="icon-button"
							aria-label={t("Room menu")}
							aria-haspopup="dialog"
							onClick={() => {
								setMenuOpened(true);
								setMenu(true);
							}}
						>
							<Icon name={primary || pane ? "more" : "menu"} />
						</button>
					</header>
					{workspace && switcher.enabled && visit && (
						<nav className="work-shortcuts" aria-label={t("Panes")}>
							<button
								type="button"
								onClick={() => {
									visit.memory.board.create = true;
									navigate("tasks");
								}}
							>
								<Icon name="plus" size={18} />
								{t("New task")}
							</button>
							<button
								className="work-board"
								title={t("Open task board")}
								type="button"
								aria-haspopup="dialog"
								onClick={switcher.show}
							>
								<Icon name="board" size={18} />
								{t("Task board")}
							</button>
							<WorkLinks />
						</nav>
					)}
					{!open ? (
						<div className="offline-banner" role="status">
							<span className="spinner" aria-hidden="true" />
							{t("Reconnecting… messages wait here until it is back.")}
						</div>
					) : null}
					{pane ? (
						<ModeLine
							room={roomKey}
							name={name}
							mode={mine}
							approved={room?.autoApproved ?? 0}
						/>
					) : (
						<ModeBanner
							room={roomKey}
							mode={mine && (mine.yolo || mine.longRunning) ? mine : undefined}
							approved={room?.autoApproved ?? 0}
						/>
					)}
					<RoomChat
						primary={!!primary}
						tasks={workspace && view?.coordinator ? tasks : undefined}
						roomKey={roomKey}
						name={name}
						composer={(toEnd) =>
							view?.readOnly ? (
								<p className="room-note">
									{t(
										"This is a dispatch thread. It shows what was sent and answered; reply in its parent room.",
									)}{" "}
									{parent ? (
										<a href={hrefFor("room", parent)}>
											{t("Open the parent room")}
										</a>
									) : null}
								</p>
							) : (
								<Composer
									key={roomKey}
									draftKey={roomKey}
									name={name}
									commands={commands}
									onAddressed={setAddressed}
									{...(toggled
										? {
												placeholder: note
													? t("Write an internal note…")
													: t("Ask AI…"),
												above: (
													<Suspense fallback={null}>
														<ModeToggle
															on={!note}
															label={t("@AI")}
															{...(mentioned
																? {
																		locked: t(
																			"The message starts with @AI, so the knight answers.",
																		),
																	}
																: {})}
															onChange={(next) =>
																setNoting(next ? undefined : roomKey)
															}
														/>
													</Suspense>
												),
											}
										: {})}
									limits={limits}
									stoppable={Boolean(room?.stoppable)}
									onSend={(text, files, typedAt, reply) => {
										if (toggled && typedAt) {
											// Without the token the message may be empty; then it goes as it was typed.
											const body = withoutLeadingAiMention(text);
											connection.say(
												roomKey,
												body === "" && files.length === 0 ? text : body,
												files,
												"turn",
												undefined,
												reply,
											);
										} else
											connection.say(
												roomKey,
												text,
												files,
												note ? "note" : undefined,
												undefined,
												reply,
											);
										toEnd(true);
									}}
									onStop={() =>
										connection.send({ type: "stop", room: roomKey })
									}
									{...(view?.kind === "group"
										? { stopLabel: t("Stop the round") }
										: {})}
									{...(dropped
										? {
												incoming: dropped,
												onIncomingTaken: () => setDropped(undefined),
											}
										: {})}
								/>
							)
						}
					/>
				</>
			)}
			{menuOpened ? (
				<Suspense fallback={null}>
					<RoomMenu
						primary={primary}
						anchor={primary || pane ? () => menuButton.current : undefined}
						open={menu}
						room={roomKey}
						mode={mine}
						muted={view?.muted === true}
						agent={agentName}
						coordinator={view?.coordinator === true}
						displayName={name}
						readOnly={view?.readOnly ?? false}
						parent={parent}
						onWebhooks={workspace ? webhook.show : undefined}
						onClose={() => setMenu(false)}
						onAskYolo={() => {
							setMenu(false);
							askRoomConfirm({
								kind: "yolo",
								room: roomKey,
								name,
								restoreFocus: () => menuButton.current,
							});
						}}
						onAskStartOver={() => {
							setMenu(false);
							askRoomConfirm({
								kind: "start-over",
								room: roomKey,
								name,
								restoreFocus: () => menuButton.current,
							});
						}}
					/>
				</Suspense>
			) : null}
			{pane ? null : <RoomSwitcher {...switcher.drawer} current={roomKey} />}
		</section>
	);
}
