import { useCallback, useRef, useState } from "react";
import type {
	TaskSummaryView,
	TasksView,
	TaskWorkSource,
} from "../../src/api-types.ts";
import type { Listing } from "./task-board-model.ts";
import type { TaskGrant } from "./task-grant.ts";
import { useWorkVisit } from "./work-return.ts";

interface Origin {
	version: number;
	order: number;
	revocation: symbol | undefined;
	source: TaskWorkSource | undefined;
}

/** A source can move or disappear without editing its child. Order successful
 * reads by request, not response, without borrowing a row or granting access. */
export function useTaskOrigins(grant: TaskGrant) {
	const board = useWorkVisit()?.memory.board;
	const sequence = useRef(0);
	const [known, set] = useState<{
		grant: TaskGrant;
		origins: Map<string, Origin>;
	}>();
	const begin = useCallback(
		(revocations: Listing<TasksView>["revocations"]) => {
			const order = ++sequence.current;
			return ({ tasks }: Pick<TasksView, "tasks">) => {
				const rows = tasks.filter(({ id, work }) => {
					const key = `task:${id}`;
					return work && revocations?.get(key) === board?.revocations.get(key);
				});
				if (!rows.length) return;
				set((held) => {
					const origins = new Map(
						held?.grant === grant ? held.origins : undefined,
					);
					for (const { id, version, work } of rows) {
						const revocation = revocations?.get(`task:${id}`);
						const prior = origins.get(id);
						if (
							prior &&
							prior.revocation === revocation &&
							(prior.version > version ||
								(prior.version === version && prior.order > order))
						)
							continue;
						origins.set(id, {
							version,
							order,
							revocation,
							source: work?.source,
						});
					}
					return { grant, origins };
				});
			};
		},
		[grant, board],
	);
	const current = board?.revocations;
	const project = useCallback(
		(task: TaskSummaryView): TaskSummaryView => {
			const origin = known?.grant === grant && known.origins.get(task.id);
			// Search can already know a newer revision than the open pane.
			// Apply its source alone; never fall back to the pane's stale link.
			if (
				!origin ||
				!task.work ||
				origin.version < task.version ||
				origin.revocation !== current?.get(`task:${task.id}`) ||
				origin.source === task.work.source
			)
				return task;
			const work = { ...task.work };
			if (origin.source) work.source = origin.source;
			else delete work.source;
			return { ...task, work };
		},
		[grant, known, current],
	);
	return { begin, project };
}
