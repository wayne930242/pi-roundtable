import { useLayoutEffect, useRef, useState } from "react";
import type { TaskSummaryView } from "../../src/api-types.ts";
import type { NewWork } from "../components/work-new.tsx";
import { useWorkVisit } from "./work-return.ts";

type Sheet =
	| { mode: "new"; flow: string; panel: NewWork; routeKey?: string }
	| { mode: "create" }
	| {
			mode: "menu" | "assign";
			original: TaskSummaryView;
			routeKey?: string;
			promoted?: "complete" | "reopen" | "assign";
	  };

/** The form or menu open over the board, and the drafts of a new task that outlive it. */
export function useTaskSheet(
	routeKey: string | undefined,
	/** The rail opens no form. */
	rail: boolean,
) {
	const memory = useWorkVisit()?.memory;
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
	useLayoutEffect(() => {
		if (memory && !rail) memory.board.create = false;
	}, [memory, rail]);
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
	const blank = () =>
		setSheet({
			mode: "new",
			flow: crypto.randomUUID(),
			panel: { kind: "choose" },
			routeKey,
		});
	// A delayed save or a sheet's closing animation can finish after another form opened.
	const close = () => setSheet((held) => (held === sheet ? undefined : held));
	return { sheet, setSheet, blank, close, latest };
}
