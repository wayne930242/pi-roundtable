import type { ReactNode } from "react";
import type { NavItem } from "../app-chrome.tsx";
import { openAgentSheet } from "../lib/agent-sheet.ts";
import { useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { openTeamSheet } from "../lib/team-sheet.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Icon, type IconName } from "./icons.tsx";
import { useKnights } from "./knight-picker.tsx";
import { Sheet } from "./sheet.tsx";
import { useWorkSheet } from "./work-sheet.tsx";

export type LeaveIndex = (then: () => void) => void;

function PaneLink({
	pane,
	label,
	icon,
	leave,
}: {
	pane: string;
	label: string;
	icon: IconName;
	leave?: LeaveIndex;
}) {
	return (
		<a
			className="menu-item menu-link"
			href={hrefFor(pane)}
			onClick={(event) => {
				if (
					!leave ||
					event.button ||
					event.shiftKey ||
					event.ctrlKey ||
					event.metaKey ||
					event.altKey
				)
					return;
				event.preventDefault();
				leave(() => navigate(pane));
			}}
		>
			<Icon name={icon} size={18} />
			{label}
		</a>
	);
}

export function WorkLinks({ leave }: { leave?: LeaveIndex }) {
	const panes = useConfig().panes;
	return (
		<>
			{panes.includes("workspace") && (
				<PaneLink
					pane="workspace"
					label={t("Files")}
					icon="folder"
					leave={leave}
				/>
			)}
			{panes.includes("schedules") && (
				<PaneLink
					pane="schedules"
					label={leave ? t("All schedules") : t("Schedules")}
					icon="schedules"
					leave={leave}
				/>
			)}
		</>
	);
}

export function WorkFooter({ leave }: { leave: LeaveIndex }) {
	const sheet = useWorkSheet("settings");
	const items = useWorkVisit()?.items;
	return (
		<footer className="work-footer">
			<WorkLinks leave={leave} />
			<button
				className="secondary"
				type="button"
				aria-haspopup="dialog"
				ref={sheet.trigger}
				onClick={sheet.show}
			>
				<Icon name="settings" size={18} />
				{t("More settings")}
			</button>
			{sheet.open && (
				<Sheet
					open
					immediate={sheet.nested}
					title={t("More settings")}
					onClose={sheet.dismiss}
				>
					<WorkMenu
						items={items ?? []}
						leave={(then) => {
							sheet.selected();
							leave(then);
						}}
					/>
				</Sheet>
			)}
		</footer>
	);
}

export function WorkMenu({
	items,
	leave,
	children,
}: {
	items: readonly NavItem[];
	leave: LeaveIndex;
	/** What stands before the items. */
	children?: ReactNode;
}) {
	const chats = useConfig().app?.home === "chats";
	const knights = useKnights();
	const groups = useSelector((state) =>
		state.order.flatMap((key) => {
			const view = state.rooms[key]?.view;
			return view?.kind === "group" ? [view] : [];
		}),
	);
	return (
		<nav className="work-menu" aria-label={t("Panes")}>
			{children}
			{items
				.filter(
					(item) =>
						!["rooms", "table", "workspace", "schedules"].includes(item.pane),
				)
				.map((item) => (
					<PaneLink key={item.pane} {...item} leave={leave} />
				))}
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
			{chats && (
				<>
					<PaneLink
						pane="arrange"
						label={t("Folders and order")}
						icon="folder"
						leave={leave}
					/>
					<PaneLink
						pane="hidden"
						label={t("Hidden and archived")}
						icon="archive"
						leave={leave}
					/>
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
		</nav>
	);
}
