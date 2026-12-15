import type { ConfigView } from "../../src/api-types.ts";
import type { RoomsState } from "./rooms.ts";

/** Only owner apps can list agent rooms. Other tiers keep their own first pane. */
export function coordinatorHome(config: ConfigView): boolean {
	return (
		config.app?.openCoordinator === true &&
		config.panes.includes("rooms") &&
		(config.tier === undefined || config.tier === "owner")
	);
}

/** A direct link can leave an unlisted view in rooms. Only order is the current listing. */
export function listedCoordinator(state: RoomsState): string | undefined {
	return state.order.find((key) => {
		const view = state.rooms[key]?.view;
		return (
			view?.kind === "agent" &&
			view.coordinator === true &&
			!state.hidden.includes(key)
		);
	});
}
