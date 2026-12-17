import type { ReactNode } from "react";
import type { NavItem } from "../app-chrome.tsx";
import { openAgentSheet } from "../lib/agent-sheet.ts";
import { useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { openTeamSheet } from "../lib/team-sheet.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Icon } from "./icons.tsx";
import { useKnights } from "./knight-picker.tsx";
import { RoomThreadsButton } from "./room-threads.tsx";
import { WaitingButton } from "./waiting-button.tsx";

export function WorkMenu({
	items,
	close,
	room,
	children,
}: {
	items: readonly NavItem[];
	close(): void;
	room: string;
	children: ReactNode;
}) {
	const board = useWorkVisit()?.memory.board;
	const chats = useConfig().app?.home === "chats";
	const knights = useKnights();
	const groups = useSelector((state) =>
		state.order.flatMap((key) => {
			const view = state.rooms[key]?.view;
			return view?.kind === "group" ? [view] : [];
		}),
	);
	function leave(open: () => void) {
		close();
		open();
	}
	return (
		<nav className="work-menu" aria-label={t("Panes")}>
			<button
				className="menu-item menu-link"
				type="button"
				onClick={() =>
					leave(() => {
						if (board) board.create = true;
						navigate("tasks");
					})
				}
			>
				<Icon name="plus" />
				{t("New task")}
			</button>
			<a
				className="menu-item menu-link"
				href={hrefFor("tasks")}
				onClick={close}
			>
				<Icon name="board" />
				{t("Task board")}
			</a>
			{items.some((item) => item.pane === "workspace") && (
				<a
					className="menu-item menu-link"
					href={hrefFor("workspace")}
					onClick={close}
				>
					<Icon name="file" />
					{t("Files")}
				</a>
			)}
			<details>
				<summary className="menu-item menu-link">
					<Icon name="shield" />
					{t("Knight templates")}
				</summary>
				<button
					className="menu-item menu-link"
					type="button"
					onClick={() => leave(() => openTeamSheet({ kind: "new-agent" }))}
				>
					{t("New knight")}
				</button>
				{knights.map((knight) => (
					<button
						key={knight.name}
						type="button"
						className="menu-item menu-link"
						onClick={() => leave(() => openAgentSheet(knight.name))}
					>
						{knight.displayName}
					</button>
				))}
			</details>
			<details>
				<summary className="menu-item menu-link">
					<Icon name="settings" />
					{t("Schedules and more settings")}
				</summary>
				{items
					.filter(
						(item) => !["rooms", "table", "workspace"].includes(item.pane),
					)
					.map((item) => (
						<a
							key={item.pane}
							href={hrefFor(item.pane)}
							className="menu-item menu-link"
							onClick={close}
						>
							<Icon name={item.icon} />
							{item.label}
						</a>
					))}
				{chats && (
					<>
						<a
							className="menu-item menu-link"
							href={hrefFor("arrange")}
							onClick={close}
						>
							<Icon name="folder" />
							{t("Folders and order")}
						</a>
						<a
							className="menu-item menu-link"
							href={hrefFor("hidden")}
							onClick={close}
						>
							<Icon name="archive" />
							{t("Hidden and archived")}
						</a>
					</>
				)}
				<button
					className="menu-item menu-link"
					type="button"
					onClick={() => leave(() => openTeamSheet({ kind: "group" }))}
				>
					{t("New group")}
				</button>
				{groups.map((group) => (
					<button
						key={group.key}
						className="menu-item menu-link"
						type="button"
						onClick={() =>
							leave(() => openTeamSheet({ kind: "group", name: group.name }))
						}
					>
						{t("Edit group")} · {group.displayName}
					</button>
				))}
				<button
					className="menu-item menu-link"
					type="button"
					onClick={() => leave(() => openTeamSheet({ kind: "archive" }))}
				>
					<Icon name="archive" />
					{t("Archived")}
				</button>
				<WaitingButton />
				<RoomThreadsButton room={room} />
				{children}
			</details>
		</nav>
	);
}
