import {
	lazy,
	type ReactNode,
	Suspense,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	RoomPage,
	SchedulesPage,
	SettingsPage,
	TaskBoardPage,
} from "./app-pages.ts";
import { ErrorBoundary } from "./components/boundary.tsx";
import { Failure } from "./components/states.tsx";
import { SteadyNav } from "./components/steady-nav.tsx";
import {
	type Slide,
	SlideContext,
	SteadyPane,
} from "./components/steady-pane.tsx";
import { store, useSelector } from "./lib/app-store.ts";
import { settleBack } from "./lib/back-swipe.ts";
import { LiveContext } from "./lib/live.ts";
import { useMedia } from "./lib/media.ts";
import { translate as t } from "./lib/messages.ts";
import { knownPane } from "./lib/page-routes.ts";
import "./lib/pocket-icons.ts";
import "./lib/space-icons.ts";
import { PocketContext, usePocketKeeper } from "./lib/pocket-live.ts";
import { usePocketPanel } from "./lib/pocket-panel.ts";
import { fixedRoom, listedCoordinator } from "./lib/primary-chat.ts";
import { navigate, type Route } from "./lib/router.ts";
import {
	SpaceLeave,
	SpacePage,
	SpacesContext,
	useSpacesKeeper,
} from "./lib/space-live.ts";
import {
	fadeIn,
	slideIn,
	slideOut,
	stepIn,
	stopMoving,
} from "./lib/steady-motion.ts";
import {
	BOARD,
	entryOf,
	entryPage,
	FILES,
	INDEX,
	type KeptPage,
	PAPER,
	pageOf,
	SHELF,
	spaceOf,
	underRoute,
	visited,
	WALL,
} from "./lib/steady-pages.ts";
import {
	MorePage,
	PocketPage,
	type Root,
	useRoots,
} from "./lib/steady-roots.ts";
import { installSteadyStyle } from "./lib/steady-style.ts";
import { PrimaryStatus, useTaskStatus } from "./lib/task-status.ts";
import { useVaultKeeper, VaultContext } from "./lib/vault-live.ts";
import { warmPage } from "./lib/warm-page.ts";
import { WorkContext, type WorkVisit } from "./lib/work-return.ts";
import { installWorkStyle } from "./lib/work-style.ts";
import type { ShellProps } from "./page-shell.tsx";
import { PageBody, waitingPage } from "./steady-page.tsx";

const PocketEditor = warmPage(() => import("./components/pocket-editor.tsx"));
const PocketPanel = lazy(() => import("./components/pocket-panel.tsx"));
const PocketLeave = lazy(() => import("./components/pocket-leave.tsx"));

/**
 * The shell of a task workspace. Each root and each page opened from one stays mounted once it was
 * visited, and a switch only changes which of them is in view. The console keys the shell by the
 * person, so another login, a gate or a refusal drops them all in the same commit.
 */
export function SteadyShell(
	shell: ShellProps & { work: NonNullable<ShellProps["work"]> },
) {
	// The switch in the header is dressed by the list's styles, which else come with the list.
	installWorkStyle();
	installSteadyStyle();
	const { config, live, items, work, listing } = shell;
	const wide = useMedia("(min-width: 1024px)");
	const pocket = config.app?.pocket === true;
	const book = usePocketKeeper(pocket, work.memory.owner);
	const vault = useVaultKeeper(config.app?.vault ? book : undefined);
	const hasSpaces = config.app?.spaces === true;
	const spaces = useSpacesKeeper(
		hasSpaces,
		shell.route.pane === SHELF,
		work.memory.owner,
	);
	const panelOpen = usePocketPanel();
	const chats = config.app?.home === "chats";
	const coordinator = useSelector(listedCoordinator);
	// The tasks are read once this login's own list has named the coordinator.
	const ready = listing.checked && coordinator !== undefined;
	const cards = useTaskStatus(ready);
	const inConversation = (key: string) =>
		key === coordinator || !!fixedRoom(store.getState(), key);
	// The list says which rooms are entries, so another one draws the shell again.
	useSelector((state) => state.order);
	const route: Route =
		!shell.route.pane ||
		(pocket && shell.route.pane === WALL) ||
		(hasSpaces && shell.route.pane === SHELF) ||
		knownPane(shell.route.pane, config.panes, true, chats, true)
			? shell.route
			: { ...shell.route, pane: config.panes[0] ?? "rooms" };

	const [forming, setForming] = useState(false);
	const [pages, setPages] = useState<readonly KeptPage[]>([]);
	const lastEntry = [...pages]
		.sort((a, b) => b.used - a.used)
		.map((page) => entryOf(page.id))
		.find((key) => key && inConversation(key));
	const roots = useRoots(
		vault.count ? coordinator : (lastEntry ?? coordinator),
		shell.waiting,
		wide,
		pocket,
		hasSpaces && {
			// Pressed inside a Space, or at the shelf, the place leads to the shelf.
			open: route.pane === SHELF ? undefined : (spaces?.only ?? spaces?.last),
		},
		vault.count,
	);
	const single = new Map(
		roots.flatMap((root) => (root.body ? [[root.pane, root] as const] : [])),
	);
	const isRoot = (id: string) =>
		id === INDEX || id === BOARD || single.has(id) || !!entryOf(id);

	// ── Which page shows, and what lies under it on a phone ──
	const options = {
		coordinator,
		entry: inConversation,
		roots: new Set(single.keys()),
	};
	const named = pageOf(route, options);
	const page = named === INDEX && forming ? BOARD : named;
	const under: Route | undefined =
		page && !isRoot(page)
			? underRoute(route, work, page)
			: page === BOARD
				? underRoute(route, work, page)
				: undefined;
	const underPage = under && pageOf(under, options);
	const homeRoom = lastEntry ?? coordinator;
	const home = homeRoom
		? { id: entryPage(homeRoom), route: { pane: "room", key: homeRoom } }
		: undefined;
	let kept = page ? visited(pages, { id: page, route }, isRoot) : pages;
	const former = (id: string) => {
		const key = entryOf(id);
		return !!key && !inConversation(key);
	};
	if (kept.some(({ id }) => former(id)))
		kept = kept.filter(({ id }) => !former(id));
	const mount = (id: string | undefined, to: Route) => {
		if (id && !kept.some((one) => one.id === id))
			kept = [...kept, { id, route: to, used: 0 }];
	};
	if (!wide && under) mount(underPage, under);
	const recent = [...kept].sort((a, b) => b.used - a.used);
	const place = (id: string): Root["place"] =>
		id === FILES || spaceOf(id) ? "full" : (single.get(id)?.place ?? "main");
	// A note opened from the wall lies beside it; from anywhere else it takes the place of what it was opened from.
	const fromWall = work.source.pane === WALL;
	const aside = wide && page === PAPER && fromWall ? PAPER : undefined;
	if (aside) mount(WALL, { pane: WALL });
	const base = aside ? WALL : page;
	// Beside the list, or a root that stands in its place, the last page read stays open.
	const beside =
		page === INDEX
			? home?.id
			: (recent.find(
					({ id }) => id !== INDEX && id !== PAPER && place(id) === "main",
				)?.id ?? home?.id);
	const full = !!base && place(base) === "full";
	const main =
		!wide || full || (page && page !== INDEX && place(page) === "main")
			? base
			: beside;
	if (wide && home && main === home.id) mount(home.id, home.route);
	if (kept !== pages) setPages(kept);
	const column =
		page && place(page) === "column" && page !== INDEX ? page : INDEX;
	const shown = (id: string) =>
		wide
			? id === main || id === aside || (!full && id === column)
			: id === page;
	const panel = pocket && wide && !full && panelOpen;

	const rooms = JSON.stringify(
		kept.flatMap(({ id }) =>
			id.startsWith("room:") ? [id.slice(5)] : (entryOf(id) ?? []),
		),
	);
	useLayoutEffect(() => {
		store.dispatch({ type: "mounted", rooms: JSON.parse(rooms) });
	}, [rooms]);
	useEffect(() => () => store.dispatch({ type: "mounted", rooms: [] }), []);

	// ── How one page gives way to another ──
	const stage = useRef<HTMLElement>(null);
	const pulled = useRef<number>(undefined);
	const before = useRef<{
		page?: string | undefined;
		under?: string | undefined;
		main?: string | undefined;
		aside?: string | undefined;
		column: string;
		wide: boolean;
	}>(undefined);
	const element = (id: string | undefined) =>
		(id &&
			stage.current?.querySelector<HTMLElement>(
				`[data-pane=${JSON.stringify(id)}]`,
			)) ||
		null;
	const order = (id: string | undefined) => {
		const pane = entryOf(id) ? "" : spaceOf(id) ? SHELF : id;
		return roots.findIndex((root) => root.pane === pane);
	};
	useLayoutEffect(() => {
		const was = before.current;
		before.current = { page, under: underPage, main, aside, column, wide };
		if (!was || was.wide !== wide) return stopMoving();
		if (wide) {
			if (was.main !== main || was.column !== column) stopMoving();
			for (const [id, old] of [
				[main, was.main],
				[column, was.column],
			]) {
				const next = element(id);
				if (id !== old && next) fadeIn(next, element(old));
			}
			const paper = element(aside);
			if (paper && !was.aside) stepIn(paper, null, 1);
			return;
		}
		if (was.page === page) return;
		const from = pulled.current ?? 0;
		pulled.current = undefined;
		stopMoving();
		const next = element(page);
		const old = element(was.page);
		if (old) old.style.transform = "";
		if (!next) return;
		// The bar stays under a Space, so another place can be pressed from it: neither lies over the other.
		const across =
			(spaceOf(page) || spaceOf(was.page)) &&
			was.under !== page &&
			underPage !== was.page;
		if (!across && was.under && (was.under === page || !under)) {
			if (old) slideOut(old, from);
		} else if (under && !across) slideIn(next, old);
		else stepIn(next, old, order(page) < order(was.page) ? -1 : 1);
	});
	// The bar's pages wait for nothing the first time they are opened.
	useEffect(() => {
		const idle = setTimeout(() => {
			for (const page of [TaskBoardPage, MorePage, SettingsPage, SchedulesPage])
				page.warm();
			if (pocket) for (const page of [PocketPage, PocketEditor]) page.warm();
		}, 1500);
		return () => clearTimeout(idle);
	}, [pocket]);

	const slide: Slide = {
		enabled: !wide && !!under && named === page,
		take() {
			stopMoving();
			const lower = element(underPage);
			if (lower) lower.dataset.under = "";
		},
		drop(moved, dx, back) {
			const lower = element(underPage);
			const stay = () => {
				pulled.current = undefined;
				settleBack(moved, dx);
				setTimeout(() => {
					if (lower) delete lower.dataset.under;
				}, 200);
			};
			if (!back || !under) return stay();
			pulled.current = dx;
			navigate(under.pane, under.key);
			// An unsaved edit can hold the page here: then it goes back to its place.
			setTimeout(() => {
				if (pulled.current !== undefined) stay();
				else if (lower) delete lower.dataset.under;
			}, 60);
		},
	};

	// ── The board: its list and what is open from it are two pages of one book ──
	const visit = useMemo((): WorkVisit => ({ ...work, items }), [work, items]);
	const boardOpen = route.pane === "tasks";
	const boardShown = shown(INDEX) || shown(BOARD);
	const board = useRef<{
		visit: WorkVisit;
		key?: string | undefined;
		live: ShellProps["live"];
	}>(undefined);
	board.current = {
		...(board.current ?? {
			visit: {
				memory: work.memory,
				source: { pane: "" },
				shared: false,
				items,
			},
			live,
		}),
		...(boardOpen && { visit, key: route.key }),
		...(boardShown && { live }),
	};
	const boardMounted =
		boardOpen ||
		(ready && (wide || kept.some(({ id }) => id === INDEX || id === BOARD)));
	const current = roots.find((root) => {
		if (!page) return !root.pane;
		if (single.has(page)) return root.pane === page;
		if (entryOf(page)) return !root.pane;
		if (page === PAPER) return root.pane === (fromWall || !wide ? WALL : "");
		if (spaceOf(page)) return root.pane === SHELF;
		if (page.startsWith("page:")) return root.pane === "more";
		return wide ? !root.pane : root.pane === "tasks";
	});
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
				current={current?.pane ?? ""}
				wide={wide}
				covered={!wide && !!under && !spaceOf(page)}
			/>
			<main
				ref={stage}
				className="route steady-stage"
				data-panel={panel || undefined}
				data-aside={!!aside || undefined}
			>
				<SlideContext.Provider value={slide}>
					<PrimaryStatus.Provider value={cards}>
						<PocketContext.Provider value={book}>
							<VaultContext.Provider value={vault.desk}>
								<SpacesContext.Provider value={spaces}>
									{boardMounted ? (
										<WorkContext.Provider value={board.current.visit}>
											<LiveContext.Provider value={board.current.live}>
												<Kept name={BOARD}>
													<TaskBoardPage
														routeKey={board.current.key}
														steady={{
															index: shown(INDEX),
															detail: shown(BOARD),
															open: boardOpen,
															room:
																route.pane === "room" ? route.key : undefined,
															place: page ?? "",
															forming: setForming,
														}}
													/>
												</Kept>
											</LiveContext.Provider>
										</WorkContext.Provider>
									) : null}
									{kept.map((one) => {
										const { id } = one;
										if (id === INDEX || id === BOARD) return null;
										const entry = entryOf(id);
										const room = entry ?? (id.startsWith("room:") || undefined);
										return (
											<SteadyPane
												key={id}
												id={id}
												place={id === aside ? "aside" : place(id)}
												detail={!isRoot(id)}
												bar={!!spaceOf(id)}
												shown={shown(id)}
											>
												<WorkContext.Provider value={visit}>
													<Kept name={id}>
														{room && !listing.checked ? (
															waitingPage
														) : id === PAPER ? (
															<PocketEditor
																key={one.route.key}
																id={one.route.key ?? ""}
															/>
														) : spaceOf(id) ? (
															<SpacePage id={one.route.key ?? ""} />
														) : entry ? (
															<RoomPage roomKey={entry} primary={items} />
														) : (
															(single.get(id)?.body ?? (
																<PageBody
																	page={one}
																	shell={shell}
																	phone={!wide}
																/>
															))
														)}
													</Kept>
												</WorkContext.Provider>
											</SteadyPane>
										);
									})}
									{!page && !coordinator ? (
										<div
											className="steady-pane"
											data-place="main"
											data-shown=""
										>
											{listing.failed ? (
												<div className="page">
													<Failure message={t("This room is not available.")} />
												</div>
											) : (
												waitingPage
											)}
										</div>
									) : null}
									{pocket && wide ? (
										<Suspense fallback={null}>
											<PocketPanel shown={panel} />
										</Suspense>
									) : null}
									{pocket ? (
										<Suspense fallback={null}>
											<PocketLeave />
										</Suspense>
									) : null}
									{spaces ? (
										<Suspense fallback={null}>
											<SpaceLeave />
										</Suspense>
									) : null}
								</SpacesContext.Provider>
							</VaultContext.Provider>
						</PocketContext.Provider>
					</PrimaryStatus.Provider>
				</SlideContext.Provider>
			</main>
		</div>
	);
}

/** A page that fails or still loads does so in its own pane. */
function Kept({ name, children }: { name: string; children: ReactNode }) {
	return (
		<ErrorBoundary resetKey={name}>
			<Suspense fallback={waitingPage}>{children}</Suspense>
		</ErrorBoundary>
	);
}
