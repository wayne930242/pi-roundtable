import type { Project } from "../project.ts";
import { ok, type Result, skipped } from "../report.ts";

/**
 * The configuration's preset and each setting it filled in; a setting the configuration wrote
 * itself is not listed, since it wins over the preset.
 */
export async function checkPreset(project: Project): Promise<Result> {
	const assembled = await project.assembled();
	if (!assembled.ok) return skipped("the configuration is not valid yet");
	const { preset } = assembled.value.config;
	if (!preset) return ok("none");
	const set =
		preset.set.length > 0
			? `it set ${preset.set.join(", ")}`
			: "it set nothing; the configuration writes each of its settings";
	return ok(
		`${preset.name}; ${set}; bash, read, edit and write run in the runner for every conversation but the owner's own`,
	);
}
