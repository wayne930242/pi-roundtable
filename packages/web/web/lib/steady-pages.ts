import type { Route } from "./router.ts";
import { type WorkSource, type WorkVisit, workHref } from "./work-return.ts";

// Which kept page a route shows in the steady shell, and which one lies under it on a phone.

/** The task board draws two pages: the list, which is a root, and what is open from it. */
export const INDEX = "tasks";
export const BOARD = "board";
const ENTRY = "entry:";
export const FILES = "page:workspace";
/** The notebook's wall is a root; the note open from it, or from a task or the panel, is one page that changes note. */
export const WALL = "pocket";
export const PAPER = "page:pocket";
/** The shelf of all Spaces is a root; each Space opened from it is a page of its own. */
export const SHELF = "space";
const SPACE = "page:space/";
/** The Space a page shows, if it is one. */
export const spaceOf = (page: string | undefined): string | undefined =>
	page?.startsWith(SPACE) ? page.slice(SPACE.length) : undefined;

export const entryPage = (room: string): string => ENTRY + room;
/** The fixed entry's room a page shows, if it is one. */
export const entryOf = (page: string | undefined): string | undefined =>
	page?.startsWith(ENTRY) ? page.slice(ENTRY.length) : undefined;

export interface PageOptions {
	/** The coordinator's room, which the bare address opens. */
	coordinator: string | undefined;
	/** Whether a room is one of the entries of the conversation root. */
	entry(room: string): boolean;
	/** The roots that are one page of their own. */
	roots: ReadonlySet<string>;
}

/** The page a route shows; none while the coordinator is not known yet. */
export function pageOf(
	{ pane, key }: Route,
	{ coordinator, entry, roots }: PageOptions,
): string | undefined {
	if (!pane) return coordinator && entryPage(coordinator);
	if (pane === "room" && key)
		return entry(key) ? entryPage(key) : `room:${key}`;
	if (pane === "tasks") return key ? BOARD : INDEX;
	if (roots.has(pane) && !key) return pane;
	// The files change place inside their page; every other page is named by its whole address.
	if (pane === "workspace") return FILES;
	if (pane === WALL) return PAPER;
	return `page:${pane}/${key ?? ""}`;
}

const routeOf = (source: WorkSource): Route => {
	if (source.pane === "room") return { pane: "room", key: source.key };
	if (source.pane !== "tasks" && source.pane !== "segment")
		return { pane: source.pane };
	const href = workHref(source);
	const key = /\/tasks\/([^/?]+)$/.exec(href)?.[1];
	return { pane: "tasks", ...(key && { key: decodeURIComponent(key) }) };
};

/** Where leaving a page of a phone goes: the root it lies over, or the page it was opened from. */
export function underRoute(
	route: Route,
	visit: WorkVisit,
	page: string,
): Route {
	if (page === BOARD) return (route.key && visit.from) || { pane: "tasks" };
	if (page.startsWith("room:")) return { pane: "tasks" };
	return routeOf(visit.source);
}

/** How many pages beside the roots stay mounted; the one longest out of view goes first. */
const KEPT = 6;

export interface KeptPage {
	id: string;
	route: Route;
	/** Counts visits, so the page longest out of view is known. */
	used: number;
}

/**
 * The kept pages once `next` is shown at its newest address. They keep the order they were first
 * opened in: a page moved within its parent would lose its scroll position and its focus.
 */
export function visited(
	pages: readonly KeptPage[],
	next: Pick<KeptPage, "id" | "route">,
	root: (id: string) => boolean,
): readonly KeptPage[] {
	const newest = Math.max(0, ...pages.map((page) => page.used));
	const held = pages.find((page) => page.id === next.id);
	if (
		held?.used === newest &&
		held.route.pane === next.route.pane &&
		held.route.key === next.route.key
	)
		return pages;
	const shown = { ...next, used: newest + 1 };
	const all = held
		? pages.map((page) => (page === held ? shown : page))
		: [...pages, shown];
	const gone = new Set(
		all
			.filter((page) => !root(page.id))
			.sort((a, b) => b.used - a.used)
			.slice(KEPT),
	);
	return gone.size ? all.filter((page) => !gone.has(page)) : all;
}
