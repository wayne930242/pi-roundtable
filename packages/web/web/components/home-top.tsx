import { Suspense } from "react";
import { NoticeBell } from "../app-pages.ts";
import { useSelector } from "../lib/app-store.ts";
import { useWaiting } from "../lib/approvals.ts";
import { useConfig } from "../lib/config.ts";
import { openMeMenu } from "../lib/menus.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { openWaiting } from "../lib/waiting.ts";
import { PersonPicture } from "./host-picture.tsx";
import { Icon } from "./icons.tsx";
import { LedgerLink } from "./ledger-link.tsx";

/**
 * The chat home's top row: the person's own picture (their knight when they made one; the menu of their account), the cards waiting on them, the
 * notice bell where the app admits more than its owners, and the "+" of the add menu. While the live connection is lost it says so here;
 * a working connection shows nothing.
 */
export function HomeTop(props: { onAdd(button: HTMLElement): void }) {
	const config = useConfig();
	const me = useSelector((state) => state.principal);
	const rows = useWaiting();
	const waiting = rows.length;
	const lost = useSelector(
		(state) =>
			state.connection === "reconnecting" || state.connection === "closed",
	);
	const label = waiting
		? plural(waiting, "{count} card waiting", "{count} cards waiting")
		: "";
	return (
		<header className="chats-top">
			<button
				type="button"
				className="chats-me"
				aria-label={t("Me")}
				aria-haspopup="menu"
				title={me?.name}
				onClick={(event) =>
					openMeMenu(event.currentTarget, {
						profile: config.panes.includes("profile"),
						connectors: config.panes.includes("connectors"),
					})
				}
			>
				{me ? (
					<PersonPicture principal={me.id} name={me.name} size={44} />
				) : (
					<Icon name="profile" size={18} />
				)}
			</button>
			{lost ? (
				<span className="live-chip chats-offline" role="status">
					{t("Reconnecting…")}
				</span>
			) : null}
			{waiting ? (
				<button
					type="button"
					className="chats-waiting"
					aria-label={label}
					onClick={() => openWaiting(rows)}
				>
					<Icon name="hourglass" size={16} />
					<span>{label}</span>
				</button>
			) : null}
			<span className="chats-top-end">
				<LedgerLink />
				{config.tier !== undefined ? (
					<Suspense fallback={null}>
						<NoticeBell />
					</Suspense>
				) : null}
				<button
					type="button"
					className="icon-button chats-add"
					aria-label={t("Add")}
					aria-haspopup="menu"
					onClick={(event) => props.onAdd(event.currentTarget)}
				>
					<Icon name="plus" />
				</button>
			</span>
		</header>
	);
}
