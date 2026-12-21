import type { ConfigView } from "../../src/api-types.ts";
import type { RoomsState } from "./rooms.ts";

/** Only owner apps can list agent rooms. Other tiers keep their own first pane. */
export function coordinatorEnabled(config: ConfigView): boolean {
	return (
		config.app?.openCoordinator === true &&
		config.panes.includes("rooms") &&
		(config.tier === undefined || config.tier === "owner")
	);
}

export function taskWorkspace(config: ConfigView): boolean {
	return coordinatorEnabled(config) && config.app?.taskWorkspace === true;
}

export function legacyNavigation(config: ConfigView): boolean {
	return taskWorkspace(config) && config.app?.legacyNavigation === true;
}

export function coordinatorHome(config: ConfigView): boolean {
	return coordinatorEnabled(config) && !legacyNavigation(config);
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

function fixedAgent(state: RoomsState, key: string) {
	if (state.hidden.includes(key)) return;
	const view = state.rooms[key]?.view;
	if (
		view?.kind === "agent" &&
		view.fixedEntry &&
		!view.helper &&
		!view.readOnly
	)
		return view;
}

export function fixedRoom(state: RoomsState, key: string | undefined) {
	if (key && state.order.includes(key)) return fixedAgent(state, key);
}

export function listedEntries(state: RoomsState) {
	return state.order.flatMap((key) => fixedAgent(state, key) ?? []);
}

export function listedCoordinatorName(state: RoomsState): string | undefined {
	const key = listedCoordinator(state);
	const view = key ? state.rooms[key]?.view : undefined;
	return view?.displayName || view?.name;
}
