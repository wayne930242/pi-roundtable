import { agentRoomKey } from "pi-roundtable";
import type { OwnerAppOptions } from "../../app/app-options.ts";
import { ownSchedule } from "../around.ts";
import type { Id, SourceInfo } from "../types.ts";

/** What of the host a Space of this owner may name: ids and names, never what is behind them. */
export interface World {
	sources: Readonly<Record<Id, SourceInfo>>;
	knights: { id: string; name: string }[];
	schedules: { id: string; title: string }[];
	/** Whom an `ask` goes to, by name. */
	coordinator?: string;
}

type Host = Pick<
	OwnerAppOptions,
	"agents" | "identity" | "schedules" | "surface" | "registry" | "excluded"
> & { spaces?: OwnerAppOptions["spaces"] };

export async function worldOf(host: Host, owner: string): Promise<World> {
	const { directory, team } = host.agents;
	const coordinator = team.coordinator();
	const name = coordinator && directory.agent(coordinator)?.displayName;
	return {
		sources: Object.fromEntries(
			Object.entries(host.spaces?.sources ?? {}).map(
				([id, { name, series }]) => [id, { name, series }],
			),
		),
		knights: await knightsOf(host),
		schedules: await schedulesOf(host, owner),
		...(name && { coordinator: name }),
	};
}

/** The active knights an owner can talk to: no helper of another one, and none of a room apart. */
async function knightsOf(host: Host): Promise<World["knights"]> {
	const knights: World["knights"] = [];
	for (const {
		name,
		displayName,
		status,
		parent,
	} of host.agents.directory.agents()) {
		if (status !== "active" || parent !== undefined) continue;
		const room = agentRoomKey(host.surface, name);
		if (host.registry.isHostRoom(room) || (await host.excluded?.(room)))
			continue;
		knights.push({ id: name, name: displayName });
	}
	return knights;
}

async function schedulesOf(
	{ schedules, identity }: Host,
	owner: string,
): Promise<World["schedules"]> {
	const own: World["schedules"] = [];
	for (const schedule of (await schedules?.all()) ?? [])
		if (await ownSchedule(identity, schedule, owner))
			own.push({ id: `${schedule.id}`, title: schedule.title });
	return own;
}
