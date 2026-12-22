import { Suspense, useEffect, useRef } from "react";
import type { ConfigView, GateStepView } from "../src/api-types.ts";
import { barTitle, type NavItem, ThemeButton } from "./app-chrome.tsx";
import { NoticeBell } from "./app-pages.ts";
import { ErrorBoundary } from "./components/boundary.tsx";
import { BrandMark } from "./components/brand-mark.tsx";
import { Icon } from "./components/icons.tsx";
import { Failure, Loading } from "./components/states.tsx";
import { WaitingButton } from "./components/waiting-button.tsx";
import { WorkBack } from "./components/work-back.tsx";
import { useSelector } from "./lib/app-store.ts";
import type { Live } from "./lib/live.ts";
import { useMedia } from "./lib/media.ts";
import { translate as t } from "./lib/messages.ts";
import { GATE_ROUTES, knownPane } from "./lib/page-routes.ts";
import {
	coordinatorHome,
	fixedRoom,
	listedCoordinator,
	taskWorkspace,
} from "./lib/primary-chat.ts";
import type { useRoomsSync } from "./lib/rooms-sync.ts";
import { hrefFor, pageKey, type Route } from "./lib/router.ts";
import { type useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import { PANE_ICONS } from "./pages/more.tsx";
import { PaneBody, PrimaryRoom } from "./pane-body.tsx";

/** What the console knows about this visit, for the shell that draws it. */
export interface ShellProps {
	config: ConfigView;
	live: Live;
	route: Route;
	items: NavItem[];
	/** The steps the person owes before anything else opens. */
	owed: readonly GateStepView[];
	forbidden: boolean;
	work: ReturnType<typeof useWorkNavigation>;
	listing: ReturnType<typeof useRoomsSync>;
	/** The cards waiting on the person. */
	waiting: number;
	openPalette(): void;
}

/** The shell with one page at a time: a rail or a tab bar, and the page the route names, mounted afresh for each. */
export function PageShell({
	config,
	live,
	route,
	items,
	owed,
	forbidden,
	work,
	listing,
	waiting,
	openPalette,
}: ShellProps) {
	const app = config.app;
	const hasApp = app !== undefined && config.panes.includes("rooms");
	// The host opens the app on the chat list: no rail and no tab bar, and a back control on the other pages.
	const chats = hasApp && app?.home === "chats";
	// Wide enough, the room list stands beside the open room.
	const wide = useMedia("(min-width: 1024px)");
	// From here the rail stands beside the page and the top and tab bars are gone.
	const sideRail = useMedia("(min-width: 720px)");
	const stage = useRef<HTMLDivElement>(null);
	const connection = useSelector((state) => state.connection);
	const gated = owed.length > 0;
	const tasks = taskWorkspace(config);
	const listingFailed = listing.failed;

	const entry =
		coordinatorHome(config) &&
		!route.pane &&
		!route.key &&
		!gated &&
		!forbidden;
	const listed = useSelector((state) => state.listed);
	const fixedKey = work && route.pane === "room" ? route.key : undefined;
	const primaryKey = useSelector(
		(state) =>
			entry ? listedCoordinator(state) : fixedRoom(state, fixedKey)?.key,
		JSON.stringify([entry, fixedKey]),
	);
	const primary = !!primaryKey || (entry && !listed && !listingFailed);
	const first = entry ? "rooms" : (config.panes[0] ?? "conversations");
	const known = (name: string) =>
		knownPane(name, config.panes, hasApp, chats, tasks);
	const pane = known(route.pane) ? route.pane : first;
	// The pages that finish an owed step, besides the person's own.
	const opensOwed = owed.some(
		(step) => step.open.page === (pane === "p" ? route.key : pane),
	);
	const gateShown =
		gated && !GATE_ROUTES.has(pane) && (!opensOwed || pane === "tasks");
	const standalone =
		primary || (pane === "tasks" && tasks && !gated && !forbidden);
	// The room and the profile fill the screen; everything else is a page in a column.
	const fill =
		standalone ||
		(hasApp && (pane === "room" || pane === "agent") && Boolean(route.key)) ||
		// The files fill the screen beside the rail, and a phone's file leaves the keyboard its room.
		(pane === "workspace" &&
			((!chats && sideRail) || /[^:/]$/.test(route.key ?? ""))) ||
		// Wide enough, the chat list is a column beside the room and fills the screen with it.
		(chats && wide && (pane === "rooms" || pane === "room"));
	const atHome = pane === "rooms" || (pane === "room" && !route.key);
	const workBar =
		work?.shared && !standalone && (pane !== "agent" || !route.key);
	const bar = workBar || (chats && !fill && !atHome);
	const current =
		pane === "room" || pane === "agent"
			? "rooms"
			: pane === "prompts"
				? "settings"
				: pane === "p"
					? `p/${route.key}`
					: pane;

	// biome-ignore lint/correctness/useExhaustiveDependencies: the route changing is the trigger
	useEffect(() => {
		stage.current?.scrollTo(0, 0);
	}, [pane, route.key]);

	const tabs: NavItem[] = (() => {
		const lead = items.slice(0, 3);
		return items.length > 4
			? [...lead, { pane: "more", label: t("More"), icon: PANE_ICONS.more }]
			: items;
	})();
	const moreItems = items.filter(
		(item) => !tabs.some((tab) => tab.pane === item.pane),
	);

	const checking =
		tasks &&
		(!app?.legacyNavigation || pane === "tasks") &&
		!forbidden &&
		!gated &&
		(!work || (!work.shared && pane !== "tasks" && !listing.checked));
	const body = checking ? (
		listingFailed ? (
			<Failure message={t("This room is not available.")} />
		) : (
			<Loading />
		)
	) : primary ? (
		primaryKey ? (
			<PrimaryRoom roomKey={primaryKey} items={items} wide={wide} />
		) : (
			<Loading />
		)
	) : (
		<PaneBody
			config={config}
			pane={pane}
			routeKey={route.key}
			forbidden={forbidden}
			gateShown={gateShown}
			owed={owed}
			wide={wide}
			moreItems={moreItems}
			openPalette={openPalette}
		/>
	);

	const online = app ? connection === "open" : live.connected;
	// Where the app admits more than its owners, the bell shows what waits on the person.
	const bell =
		config.tier !== undefined ? (
			<Suspense fallback={null}>
				<NoticeBell />
			</Suspense>
		) : null;
	const chip = (
		<span
			className="live-chip"
			data-on={online || undefined}
			title={online ? t("Receiving live updates") : t("Reconnecting")}
		>
			{online ? t("Live") : t("Reconnecting…")}
		</span>
	);

	return (
		<div
			className="app"
			data-fill={fill || undefined}
			data-home={chats || standalone || workBar ? "chats" : undefined}
			data-bar={bar || undefined}
		>
			{standalone ? null : (
				<aside className="rail">
					<div className="brand">
						<BrandMark />
						<h1>{config.title}</h1>
					</div>
					<nav className="rail-nav" aria-label={t("Panes")}>
						{items.map((item) => (
							<a
								key={item.pane}
								className="rail-link"
								href={hrefFor(item.pane)}
								aria-current={item.pane === current ? "page" : undefined}
							>
								<Icon name={item.icon} />
								{item.label}
								{item.pane === "rooms" && waiting ? (
									<span className="tab-badge">{waiting}</span>
								) : null}
							</a>
						))}
					</nav>
					<div className="rail-foot">
						{chip}
						<WaitingButton />
						{bell}
						{hasApp ? (
							<button
								type="button"
								className="icon-button"
								aria-label={t("Find a room")}
								onClick={openPalette}
							>
								<Icon name="search" />
							</button>
						) : null}
						<ThemeButton />
					</div>
				</aside>
			)}
			<div className="stage" ref={stage} data-fill={fill || undefined}>
				{standalone ? null : (
					<header className="topbar" data-work={workBar || undefined}>
						{workBar ? (
							<>
								<WorkContext.Provider value={work}>
									<WorkBack
										board={atHome || pane === "table"}
										fresh={listing.fresh}
									/>
								</WorkContext.Provider>
								<h1>{barTitle(pane, items, current, config.title)}</h1>
							</>
						) : chats ? (
							<>
								<a
									className="icon-button back-link"
									href={hrefFor("rooms")}
									aria-label={t("Back to rooms")}
								>
									<Icon name="back" />
								</a>
								<h1>{barTitle(pane, items, current, config.title)}</h1>
							</>
						) : (
							<>
								<div className="brand">
									<BrandMark />
									<h1>{config.title}</h1>
								</div>
								<div className="topbar-end">
									{chip}
									<WaitingButton />
									{bell}
									<ThemeButton />
								</div>
							</>
						)}
					</header>
				)}
				<main
					className="route"
					key={JSON.stringify([
						work?.memory.owner,
						work?.memory.generation,
						// Unmount the old chat even if loading the gate suspends.
						gated || forbidden,
						primary ? "primary" : pageKey(pane, route.key, wide),
					])}
				>
					<ErrorBoundary resetKey={`${pane}/${route.key ?? ""}`}>
						<Suspense
							fallback={
								<div className="page">
									<Loading />
								</div>
							}
						>
							<WorkContext.Provider value={work && { ...work, items }}>
								{body}
							</WorkContext.Provider>
						</Suspense>
					</ErrorBoundary>
				</main>
			</div>
			{standalone ? null : (
				<nav className="tabbar" aria-label={t("Panes")}>
					{tabs.map((item) => (
						<a
							key={item.pane}
							className="tab"
							href={hrefFor(item.pane)}
							aria-current={
								item.pane === current ||
								(item.pane === "more" &&
									moreItems.some((m) => m.pane === current))
									? "page"
									: undefined
							}
						>
							<Icon name={item.icon} size={22} />
							<span>{item.label}</span>
							{item.pane === "rooms" && waiting ? (
								<span className="tab-badge">{waiting}</span>
							) : null}
						</a>
					))}
				</nav>
			)}
		</div>
	);
}
