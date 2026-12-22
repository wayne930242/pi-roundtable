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

/** The task workspace in its own shell: its pages stay mounted and one switch shows another. */
export function steadyWorkspace(config: ConfigView): boolean {
	return taskWorkspace(config) && !legacyNavigation(config);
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

/** The entries of the conversation root: the coordinator first, then the other fixed ones. */
export function conversationEntries(state: RoomsState) {
	const key = listedCoordinator(state);
	const first = key ? state.rooms[key]?.view : undefined;
	const rest = listedEntries(state).filter((view) => view.key !== key);
	return first ? [first, ...rest] : rest;
}

export function listedCoordinatorName(state: RoomsState): string | undefined {
	const key = listedCoordinator(state);
	const view = key ? state.rooms[key]?.view : undefined;
	return view?.displayName || view?.name;
}
