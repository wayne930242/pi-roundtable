import { type ReactNode, Suspense, useRef } from "react";
import { type NavItem, ThemeButton } from "./app-chrome.tsx";
import { ErrorBoundary } from "./components/boundary.tsx";
import { Icon } from "./components/icons.tsx";
import { type NavRoot, SteadyNav } from "./components/steady-nav.tsx";
import { SteadyPane } from "./components/steady-pane.tsx";
import { useSelector } from "./lib/app-store.ts";
import { installStyle } from "./lib/lazy-style.ts";
import { useMedia } from "./lib/media.ts";
import { translate as t } from "./lib/messages.ts";
import { useNotices } from "./lib/notices.ts";
import "./lib/space-icons.ts";
import { hrefFor } from "./lib/router.ts";
import {
	ShelfPage,
	SpaceLeave,
	SpacePage,
	SpacesContext,
	useSpacesKeeper,
} from "./lib/space-live.ts";
import { SHELF } from "./lib/steady-pages.ts";
import type { ShellProps } from "./page-shell.tsx";
import { PANE_ICONS } from "./pages/more.tsx";
import { PaneBody } from "./pane-body.tsx";
import { waitingPage } from "./steady-page.tsx";
import moreCss from "./styles/steady-more.css" with { type: "text" };
import css from "./styles/steady-shell.css" with { type: "text" };

/** Pages beside the panes that he has too: of his own account, and of the host. */
const PAGES: ReadonlySet<string> = new Set([
	"settings",
	"notices",
	"onboarding",
	"p",
]);

/** The pages under More. His settings are always there: without rooms nothing else may let him log out. */
function pagesOf(items: readonly NavItem[]): NavItem[] {
	const pages = items.filter(({ pane }) => pane !== SHELF && pane !== "rooms");
	return pages.some(({ pane }) => pane === "settings")
		? pages
		: [
				...pages,
				{
					pane: "settings",
					label: t("Settings"),
					icon: PANE_ICONS.settings,
				},
			];
}

/**
 * The shell of someone who is no owner and whom a Space is shared with: the Spaces, and under More
 * all else that he is served. With rooms of his own he comes here for the Spaces alone.
 */
export function SharedShell(shell: ShellProps) {
	installStyle("steady-shell", css);
	installStyle("steady-more", moreCss);
	const { config, route, items, waiting } = shell;
	const wide = useMedia("(min-width: 1024px)");
	const person = useSelector((state) => state.principal?.id);
	const book = useSpacesKeeper(person !== undefined, true, person ?? "");
	const { pane, key } = route;
	const more = pane === "more";
	const known = config.panes.some((one) => one === pane) || PAGES.has(pane);
	const at = more ? "more" : known ? "page" : SHELF;
	// The Space he was in last stays as he left it while he is under More.
	const open = useRef<string>(undefined);
	if (at === SHELF && key) open.current = key;
	const space = open.current;
	const rooms = items.find((item) => item.pane === "rooms");
	const roots: NavRoot[] = [
		{
			pane: SHELF,
			key: at === SHELF ? undefined : (book?.only ?? book?.last),
			label: t("Spaces"),
			icon: "space",
		},
		...(rooms
			? [
					{
						pane: "rooms",
						label: rooms.label,
						icon: rooms.icon,
						count: waiting,
					},
				]
			: []),
		{ pane: "more", label: t("More"), icon: "settings", end: true },
	];
	const place = (id: string, shown: boolean, body: ReactNode, bar = false) => (
		<SteadyPane
			key={id}
			id={id}
			place="full"
			detail={bar}
			bar={bar}
			shown={shown}
		>
			<ErrorBoundary resetKey={id}>
				<Suspense fallback={waitingPage}>{body}</Suspense>
			</ErrorBoundary>
		</SteadyPane>
	);
	return (
		<div
			className="app"
			data-steady={wide ? "wide" : "phone"}
			data-home="chats"
			data-bar=""
		>
			<SteadyNav
				label={t("Panes")}
				roots={roots}
				current={at === SHELF ? SHELF : "more"}
				wide={wide}
				covered={false}
			/>
			<main className="route steady-stage">
				<SpacesContext.Provider value={book}>
					{place(SHELF, at === SHELF && !key, <ShelfPage />)}
					{space
						? place(
								`page:space/${space}`,
								at === SHELF && key === space,
								<SpacePage id={space} />,
								true,
							)
						: null}
					{more ? place("more", true, <More shell={shell} />) : null}
					{at === "page"
						? place(
								`page:${pane}/${key ?? ""}`,
								true,
								<Page shell={shell} />,
								true,
							)
						: null}
					{book ? (
						<Suspense fallback={null}>
							<SpaceLeave />
						</Suspense>
					) : null}
				</SpacesContext.Provider>
			</main>
		</div>
	);
}

function More({ shell: { items, config } }: { shell: ShellProps }) {
	const { badge } = useNotices();
	const rows = pagesOf(items);
	return (
		<div className="steady-more">
			<header className="steady-head">
				<h1>{t("More")}</h1>
				<ThemeButton />
			</header>
			<div className="steady-body">
				<nav aria-label={t("Panes")}>
					<div className="more-rows">
						{rows.map(({ pane, label, icon }) => (
							<a key={pane} href={hrefFor(pane)}>
								<Icon name={icon} size={18} />
								<span>{label}</span>
							</a>
						))}
						{config.tier === undefined ? null : (
							<a href={hrefFor("notices")}>
								<Icon name="bell" size={18} />
								<span>{t("Notices")}</span>
								{badge > 0 ? <small>{badge}</small> : null}
							</a>
						)}
					</div>
				</nav>
			</div>
		</div>
	);
}

/** One of the pages under More, with the way back to it. */
function Page({ shell }: { shell: ShellProps }) {
	const { config, route, items, openPalette } = shell;
	const { pane, key } = route;
	const at = pane === "p" ? `p/${key}` : pane;
	const title =
		pagesOf(items).find((item) => item.pane === at)?.label ??
		config.pages?.find((page) => pane === "p" && page.id === key)?.label ??
		(pane === "notices" ? t("Notices") : "");
	return (
		<>
			<header className="space-head">
				<a
					className="icon-button"
					href={hrefFor("more")}
					aria-label={t("Back to {name}", { name: t("More") })}
				>
					<Icon name="back" />
				</a>
				<div className="space-name">
					<h1>{title}</h1>
				</div>
			</header>
			<div className="steady-body">
				<PaneBody
					config={config}
					pane={pane}
					routeKey={key}
					forbidden={false}
					gateShown={false}
					owed={[]}
					wide={false}
					moreItems={items}
					openPalette={openPalette}
				/>
			</div>
		</>
	);
}
