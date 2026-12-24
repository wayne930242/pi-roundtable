import { useSelector } from "./app-store.ts";
import { translate as t } from "./messages.ts";
import { fixedRoom, listedCoordinatorName } from "./primary-chat.ts";
import { navigate } from "./router.ts";
import { SHELF, WALL } from "./steady-pages.ts";
import { useWorkVisit } from "./work-return.ts";

/** Where the way back of a page of the task board goes, and what that place is called. */
export function usePageBack(): { name: string; go(): void } {
	const from = useWorkVisit()?.from;
	const name = useSelector(
		(state) => {
			if (from?.pane === "") return listedCoordinatorName(state);
			const entry = from?.pane === "room" && fixedRoom(state, from.key);
			return entry ? entry.displayName || entry.name : undefined;
		},
		JSON.stringify([from?.pane, from?.key]),
	);
	const place =
		name ??
		(from?.pane === WALL
			? t("Notebook")
			: from?.pane === SHELF
				? t("Spaces")
				: from?.pane === "more"
					? t("More")
					: undefined);
	return place && from
		? { name: place, go: () => navigate(from.pane, from.key) }
		: { name: t("Tasks"), go: () => navigate("tasks") };
}
