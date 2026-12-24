import type { OwnerAppOptions } from "../app/app-options.ts";
import type { SpaceView } from "./api-types.ts";
import { partsOf } from "./parts.ts";
import type { SpaceSchedules } from "./schedules.ts";
import type { SpaceDef } from "./types.ts";

/** What a Space names of the host around it, as it is now. */
export async function around(
	{ agents }: Pick<OwnerAppOptions, "agents">,
	schedules: Pick<SpaceSchedules, "view">,
	owner: string,
	def: SpaceDef,
): Promise<Pick<SpaceView, "schedules" | "knights">> {
	const named = new Set(
		partsOf(def, "Schedule").map(({ props }) => props.schedule),
	);
	const asked = new Set(
		partsOf(def, "Button").flatMap(({ on }) =>
			on?.press?.do === "task" ? on.press.agent : [],
		),
	);
	return {
		schedules: Object.fromEntries(
			await Promise.all(
				[...named].map(
					async (name) => [name, await schedules.view(owner, name)] as const,
				),
			),
		),
		knights: Object.fromEntries(
			[...asked].map((name) => [
				name,
				agents.directory.agent(name)?.displayName ?? null,
			]),
		),
	};
}
