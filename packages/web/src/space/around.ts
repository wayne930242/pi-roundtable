import type { OwnerAppOptions } from "../app/app-options.ts";
import type { SpaceSchedule, SpaceView } from "./api-types.ts";
import { partsOf } from "./parts.ts";
import type { SpaceDef } from "./types.ts";

/** Whether a schedule is this owner's own. An old one names its creator by a user id that became a principal's. */
export const ownSchedule = async (
	identity: Pick<OwnerAppOptions["identity"], "principal">,
	{ createdById: by }: { createdById: string },
	owner: string,
): Promise<boolean> =>
	by === owner || (await identity.principal(by))?.id === owner;

/** What a Space names of the host around it, as it is now. */
export async function around(
	{
		schedules,
		agents,
		identity,
	}: Pick<OwnerAppOptions, "schedules" | "agents" | "identity">,
	owner: string,
	def: SpaceDef,
): Promise<Pick<SpaceView, "schedules" | "knights">> {
	/** The owner's own schedule: another one is as good as gone. */
	async function schedule(name: string): Promise<SpaceSchedule | null> {
		if (!/^\d{1,9}$/.test(name)) return null;
		const found = await schedules?.get(Number(name));
		if (!found || !(await ownSchedule(identity, found, owner))) return null;
		return {
			title: found.title,
			nextRun: found.paused ? null : found.nextRun.toISOString(),
			...(found.paused && { paused: true as const }),
			...(found.lastRun && { lastRun: found.lastRun.toISOString() }),
			...(found.lastStatus && { lastStatus: found.lastStatus }),
		};
	}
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
				[...named].map(async (name) => [name, await schedule(name)] as const),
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
