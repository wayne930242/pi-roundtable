import { useEffect, useRef, useState } from "react";
import { transition } from "./motion.ts";

/** The page's route: a pane, and for conversations optionally one conversation's key. */
export interface Route {
	pane: string;
	key?: string;
}

let mountPath: string | undefined;
/** The pane the root path shows. */
let homePane = "";
/** The shell keeps its pages mounted and moves them itself, so a change of route is no transition of the whole page. */
let still = false;
export function setRouting(
	mount: string | undefined,
	home = "",
	steady = false,
): void {
	mountPath = mount;
	homePane = home;
	still = steady;
}
/** The path the page is mounted under, if it routes by path. */
export const mountOf = (): string | undefined => mountPath;
function current(): Route {
	try {
		const path = mountPath
			? window.location.pathname.slice(mountPath.length).replace(/^\//, "")
			: // A hash route carries its query after the path: `#/room/<key>?message=3`.
				(window.location.hash.replace(/^#\/?/, "").split("?")[0] ?? "");
		const [pane = "", key] = path.split("/").map(decodeURIComponent);
		// Only a bare entry has an empty pane. Malformed links use the unknown-pane fallback.
		return { pane: !pane && path ? "/" : pane, ...(key ? { key } : {}) };
	} catch {
		return { pane: "/" };
	}
}

/** The route the address names now, for code outside a component. */
export const currentRoute = (): Route => current();

/** An asset the server ships under the mount (the install icons); relative when the page is not mounted. */
export const assetHref = (path: string): string =>
	`${mountPath ? `${mountPath}/` : "./"}${path}`;

export const hrefFor = (pane: string, key?: string): string =>
	`${mountPath ? `${mountPath}/` : "#/"}${pane === homePane && mountPath && !key ? "" : pane}${key ? `/${encodeURIComponent(key)}` : ""}`;

/** Asked before the page is left; `proceed` carries on with the navigation, dropping the block. */
export type NavigationBlocker = (proceed: () => void) => void;

let blocker: NavigationBlocker | undefined;
let releaseGuard: (() => void) | undefined;

/**
 * Holds navigation back until the blocker lets it through: `navigate()` asks it first, and
 * the browser's back (or a swipe) is caught by a sentinel history entry pushed while the block
 * stands. Returns the release; call it once there is nothing to protect any more.
 */
export function blockNavigation(ask: NavigationBlocker): () => void {
	blocker = ask;
	const href = window.location.href;
	// Carry the entry's opaque work marker through Cancel, Save and repeated Back.
	const original = window.history.state;
	const guard = { ...original, rtGuard: true };
	window.history.pushState(guard, "", href);
	const onPop = (event: PopStateEvent) => {
		// Landing on a sentinel (forward) is not leaving; only a step out of it is.
		if ((event.state as { rtGuard?: boolean } | null)?.rtGuard) return;
		event.stopImmediatePropagation();
		// Stand back on the sentinel so the page stays where it is until the person decides.
		window.history.pushState(guard, "", href);
		ask(() => {
			release();
			// The sentinel and the page's own entry are both behind the destination.
			window.history.go(-2);
		});
	};
	window.addEventListener("popstate", onPop, true);
	const release = () => {
		if (blocker !== ask) return;
		blocker = undefined;
		releaseGuard = undefined;
		window.removeEventListener("popstate", onPop, true);
		// The sentinel stays in the history as a copy of the page; it is no longer a guard.
		if ((window.history.state as { rtGuard?: boolean } | null)?.rtGuard)
			window.history.replaceState(original, "", window.location.href);
	};
	releaseGuard = release;
	return release;
}

/**
 * What names the page under the topbar: a new name mounts it afresh, with its state and its
 * entrance. Beside the list the room changes under it, and the files change place inside their
 * pane, so both keep one name and the list, the tree and what they hold stay where they are.
 */
export function pageKey(pane: string, key: string | undefined, wide: boolean) {
	if (wide && pane === "room") return "room";
	if (pane === "workspace" || pane === "tasks") return pane;
	return `${pane}/${key ?? ""}`;
}

/** Goes to a pane (and key) as the browser's own navigation would, with a view transition. */
export function navigate(
	pane: string,
	key?: string,
	options: { replace?: boolean; cardMarker?: string; fromShelf?: boolean } = {},
): void {
	const href = hrefFor(pane, key);
	const replace = options.replace === true;
	const shelf =
		options.fromShelf &&
		window.location.href ===
			new URL(hrefFor("space"), window.location.href).href
			? key
			: undefined;
	if (blocker) {
		blocker(() => {
			releaseGuard?.();
			go(href, replace, options.cardMarker, shelf);
		});
		return;
	}
	go(href, replace, options.cardMarker, shelf);
}

function go(
	href: string,
	replace: boolean,
	cardMarker?: string,
	shelf?: string,
): void {
	// A step that only stands in for another leaves no history entry behind it, so Back does not return to it.
	if (replace) {
		window.history.replaceState(null, "", href);
		window.dispatchEvent(new PopStateEvent("popstate"));
		return;
	}
	if (mountPath || cardMarker || shelf) {
		window.history.pushState(
			cardMarker ? { rtCard: cardMarker } : shelf ? { rtShelf: shelf } : null,
			"",
			href,
		);
		window.dispatchEvent(new PopStateEvent("popstate"));
	} else window.location.hash = href.slice(1);
}

export function useRoute(): Route {
	const [route, setRoute] = useState<Route>(current);
	const shown = useRef(route);
	shown.current = route;
	useEffect(() => {
		const onChange = () => {
			const next = current();
			// A history step can land on the very same file with a different work origin.
			// Update the visit without moving the file itself or replaying its entrance.
			if (next.pane === shown.current.pane && next.key === shown.current.key) {
				if (window.history.state?.rtWork || next.pane === "tasks")
					setRoute(next);
				return;
			}
			// A move inside the files pane changes what one pane lists; a cross-fade of the whole page would flash it.
			if (
				still ||
				(next.pane === "workspace" && shown.current.pane === "workspace")
			)
				setRoute(next);
			else transition(() => setRoute(next));
			if (!still) window.scrollTo(0, 0);
		};
		window.addEventListener("hashchange", onChange);
		window.addEventListener("popstate", onChange);
		const click = (event: MouseEvent) => {
			if (
				!mountPath ||
				event.button !== 0 ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey ||
				event.defaultPrevented
			)
				return;
			const anchor =
				event.target instanceof Element ? event.target.closest("a") : null;
			if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
			const url = new URL(anchor.href);
			if (
				url.origin !== window.location.origin ||
				!url.pathname.startsWith(`${mountPath}/`)
			)
				return;
			event.preventDefault();
			// Every useRoute hears the step: the first listener takes the click and the rest see it prevented,
			// so a page with a route of its own (the files pane, kept mounted across folders) would stay behind.
			window.history.pushState(null, "", url);
			window.dispatchEvent(new PopStateEvent("popstate"));
		};
		document.addEventListener("click", click);
		return () => {
			window.removeEventListener("hashchange", onChange);
			window.removeEventListener("popstate", onChange);
			document.removeEventListener("click", click);
		};
	}, []);
	return route;
}
