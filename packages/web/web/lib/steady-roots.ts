import { createElement, type ReactNode, useMemo } from "react";
import type { NavRoot } from "../components/steady-nav.tsx";
import { useSelector } from "./app-store.ts";
import { translate as t } from "./messages.ts";
import { listedCoordinator, listedCoordinatorName } from "./primary-chat.ts";
import { ShelfPage } from "./space-live.ts";
import { SHELF, WALL } from "./steady-pages.ts";
import { warmPage } from "./warm-page.ts";

export const MorePage = warmPage(() => import("../pages/steady-more.tsx"));
export const PocketPage = warmPage(() => import("../pages/pocket.tsx"));

/** A place the bar or the rail switches to. */
export interface Root extends NavRoot {
	/** Where its page stands on a wide screen. */
	place: "column" | "main" | "full";
	/** Its page, for a root that is one page; the conversation and the tasks draw their own. */
	body?: ReactNode;
}

/** The roots in the order the bar shows them. A root of one page needs its row here and its pane among `ROOT_PANES`. */
export function useRoots(
	entry: string | undefined,
	waiting: number,
	wide: boolean,
	pocket: boolean,
	/** The Spaces, and the one the place leads to when that is not the shelf; false on a host without them. */
	spaces: false | { open: string | undefined },
	vault = 0,
): Root[] {
	const name = useSelector(listedCoordinatorName);
	const coordinator = useSelector(listedCoordinator);
	const shelf = spaces !== false;
	const space = spaces ? spaces.open : undefined;
	return useMemo((): Root[] => {
		return [
			{
				pane: "",
				key: entry === coordinator ? undefined : entry,
				label: name || t("Conversation"),
				icon: "rooms",
				place: "main",
				count: vault + (wide ? waiting : 0),
			},
			{
				pane: "tasks",
				label: t("Tasks"),
				icon: "list",
				place: "column",
				phoneOnly: true,
				count: waiting,
			},
			...(pocket
				? [
						{
							pane: WALL,
							label: t("Notebook"),
							icon: "paper",
							place: "full",
							body: createElement(PocketPage),
						} as const,
					]
				: []),
			...(shelf
				? [
						{
							pane: SHELF,
							key: space,
							label: t("Spaces"),
							icon: "space",
							place: "full",
							body: createElement(ShelfPage),
						} as const,
					]
				: []),
			{
				pane: "more",
				label: t("More"),
				icon: "settings",
				place: "column",
				end: true,
				body: createElement(MorePage),
			},
		];
	}, [entry, coordinator, name, waiting, wide, pocket, shelf, space, vault]);
}
