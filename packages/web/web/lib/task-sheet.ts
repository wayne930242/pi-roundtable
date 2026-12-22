import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { TaskSummaryView } from "../../src/api-types.ts";
import type { NewWork } from "../components/work-new.tsx";
import { useWorkVisit } from "./work-return.ts";

type Sheet =
	| { mode: "new"; flow: string; panel: NewWork; routeKey?: string }
	| { mode: "create" }
	| {
			mode: "menu" | "assign" | "edit" | "progress";
			original: TaskSummaryView;
			routeKey?: string;
			promoted?: "complete" | "reopen" | "assign";
	  };

/** The form or menu open over the board, and the drafts of a new task that outlive it. */
export function useTaskSheet(
	routeKey: string | undefined,
	phone: boolean,
	/** The rail opens no form; a shell that keeps the board mounted is told when one takes the detail's place. */
	shell: "rail" | ((forming: boolean) => void) | undefined,
) {
	const visit = useWorkVisit();
	const memory = visit?.memory;
	const rail = shell === "rail";
	const [sheet, setSheet] = useState<Sheet | undefined>(() =>
		!rail && memory?.board.create
			? {
					mode: "new",
					flow: crypto.randomUUID(),
					panel: { kind: "choose" },
					routeKey,
				}
			: undefined,
	);
	const blank = useCallback(
		() =>
			setSheet({
				mode: "new",
				flow: crypto.randomUUID(),
				panel: { kind: "choose" },
				routeKey,
			}),
		[routeKey],
	);
	// A board that stays mounted is asked for a new task by the visit, not by its first render.
	const visited = useRef(visit);
	useLayoutEffect(() => {
		if (!memory || rail) return;
		if (visited.current !== visit && memory.board.create) blank();
		visited.current = visit;
		memory.board.create = false;
	}, [memory, rail, visit, blank]);
	const forming =
		sheet?.mode === "new" &&
		sheet.routeKey === routeKey &&
		!(phone && sheet.panel.kind === "choose");
	const tell = typeof shell === "function" ? shell : undefined;
	useLayoutEffect(() => {
		tell?.(forming);
	}, [tell, forming]);
	const latest = useRef(sheet);
	useLayoutEffect(() => {
		latest.current = sheet;
		if (!memory || sheet?.mode !== "new") return;
		const board = memory.board;
		const { flow, panel } = sheet;
		if (panel.kind === "direct") board.newTasks.set(flow, panel.assignee);
		else if (panel.kind === "handoff" && !board.newTasks.has(flow))
			board.newTasks.set(flow, null);
		return () => {
			if (
				!board.handoffs.has(flow) &&
				!board.drafts.has(JSON.stringify([flow, 0]))
			)
				board.newTasks.delete(flow);
		};
	}, [sheet, memory]);
	// A delayed save or a sheet's closing animation can finish after another form opened.
	const close = () => setSheet((held) => (held === sheet ? undefined : held));
	return { sheet, setSheet, blank, close, latest };
}
