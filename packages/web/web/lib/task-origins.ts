import { useCallback, useRef, useState } from "react";
import type {
	TaskSummaryView,
	TasksView,
	TaskWorkSource,
} from "../../src/api-types.ts";
import { type Listing, sourceVersion } from "./task-board-model.ts";
import type { TaskGrant } from "./task-grant.ts";
import { useWorkVisit } from "./work-return.ts";

interface Origin {
	version: number;
	order: number;
	revocation: symbol | undefined;
	source: TaskWorkSource | undefined;
}

interface Snapshot {
	grant: TaskGrant;
	origins: ReadonlyMap<string, Origin>;
}

/** A source can move or disappear without editing its child. Order successful
 * reads by request, not response, without borrowing a row or granting access. */
export function useTaskOrigins(grant: TaskGrant) {
	const board = useWorkVisit()?.memory.board;
	const sequence = useRef(0);
	// Several reads may settle before React renders. Decide draft retirement
	// against the last accepted snapshot, never inside a state updater.
	const latest = useRef<Snapshot>(undefined);
	const [known, publish] = useState<Snapshot>();
	const begin = useCallback(
		(revocations: Listing<TasksView>["revocations"]) => {
			const order = ++sequence.current;
			return ({ tasks }: Pick<TasksView, "tasks">) => {
				const previous =
					latest.current?.grant === grant ? latest.current.origins : undefined;
				let origins: Map<string, Origin> | undefined;
				let retired = false;
				for (const { id, version, work } of tasks) {
					const key = `task:${id}`;
					const revocation = revocations?.get(key);
					if (revocation !== board?.revocations.get(key)) continue;
					const prior = (origins ?? previous)?.get(id);
					const draft = board?.handoffs.get(key);
					if (!work && !prior && !draft?.sourced) continue;
					if (
						prior &&
						prior.revocation === revocation &&
						(prior.version > version ||
							(prior.version === version && prior.order > order))
					)
						continue;
					origins ??= new Map(previous);
					origins.set(id, { version, order, revocation, source: work?.source });
					if (
						board &&
						!work?.source &&
						draft?.sourced &&
						(draft.version ?? 0) <= version
					) {
						board.handoffs.delete(key);
						retired = true;
					}
				}
				if (!origins) return;
				latest.current = { grant, origins };
				publish(latest.current);
				if (retired) board?.changed.emit();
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
				origin.version < sourceVersion(task) ||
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
