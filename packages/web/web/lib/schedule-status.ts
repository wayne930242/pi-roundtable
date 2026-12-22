import { translate as t } from "./messages.ts";

/** Scheduler stores an outcome with an optional precheck prefix. Notes, errors and
 * skip reasons are free text (possibly truncated), not translation keys. */
export function scheduleStatus(status: string): string {
	if (status === "running") return t("Running");
	if (
		status === "skipped by precheck" ||
		status.startsWith("skipped by precheck (")
	)
		return t("Skipped after the precheck");
	const wake = "woken by precheck; ";
	if (status.startsWith(wake))
		return t("Precheck requested a run: {result}", {
			result: result(status.slice(wake.length)),
		});
	if (status.startsWith("precheck failed (")) {
		const split = "), woke; ";
		const pos = status.indexOf(split);
		return pos < 0
			? t("Precheck failed. Run requested.")
			: t("Precheck failed. Run requested: {result}", {
					result: result(status.slice(pos + split.length)),
				});
	}
	return result(status);
}
function result(status: string) {
	switch (status) {
		case "ran":
			return t("Completed");
		case "skipped: missed while offline":
			return t("Skipped while offline");
		case "skipped: the host stopped before its run":
			return t("Stopped before the run");
		case "skipped: the host stopped during its precheck":
			return t("Stopped during the precheck");
		case "skipped: precheck approval scope not verified":
			return t("Skipped because precheck approval could not be verified");
		case "skipped: the scheduled approval could not be verified":
			return t("Skipped because schedule approval could not be verified");
		case "failed: schedule could not be dispatched":
			return t("Could not start the run");
	}
	if (status.startsWith("failed: ")) return t("Run failed");
	if (status.startsWith("skipped: ")) return t("Skipped");
	return t("The run result is unavailable.");
}
