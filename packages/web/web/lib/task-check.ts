import type { TaskCheckView } from "../../src/api-types.ts";
import { store, useSelector } from "./app-store.ts";
import { translate as t } from "./messages.ts";
import { listedCoordinatorName } from "./primary-chat.ts";

const named = (name: string | undefined) => name || t("The coordinator");

/** Who looks over a new task, by the name the host gave. */
export const coordinatorName = () =>
	named(listedCoordinatorName(store.getState()));
export const useCoordinatorName = () =>
	named(useSelector(listedCoordinatorName));

/** A task made with a check, until the owner has decided it: it has no conversation and starts nobody. */
export const checked = (task: {
	status: string;
	check?: TaskCheckView | undefined;
}): TaskCheckView | undefined =>
	task.status === "open" && task.check?.fresh ? task.check : undefined;

/** Why a look at a task ended without findings, in plain words. */
export const failureOf = (
	{ failure }: TaskCheckView,
	coordinator: string,
): string =>
	failure === "unavailable"
		? t("{name} is not there to look at it. Nothing was started.", {
				name: coordinator,
			})
		: t("{name} ended without an answer. Nothing was started.", {
				name: coordinator,
			});
