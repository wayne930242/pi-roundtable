import { useSyncExternalStore } from "react";
import { targetKey } from "./task-view.ts";
import type { TaskTarget } from "./task-workspace.ts";
import type { taskMemory } from "./work-return.ts";

type Board = ReturnType<typeof taskMemory>;
interface ClosingTarget extends TaskTarget {
	agent: string;
}

export function knownClosed(
	board: Board | undefined,
	link: ClosingTarget,
	connects: number,
) {
	const fact = board?.closedCampaigns.get(targetKey(link));
	return fact?.agent === link.agent && fact.connects === connects;
}

/** The receipt and transcript can arrive in either order and in different panes. */
export function rememberClosing(
	board: Board | undefined,
	link: ClosingTarget,
	connects: number,
) {
	if (!board || knownClosed(board, link, connects)) return;
	board.closedCampaigns.set(targetKey(link), { agent: link.agent, connects });
	board.changed.emit();
}

export function useKnownClosing(
	board: Board | undefined,
	link: ClosingTarget | undefined,
	connects: number,
) {
	return useSyncExternalStore(
		board?.changed.subscribe ?? (() => () => {}),
		() => !!link && knownClosed(board, link, connects),
	);
}
