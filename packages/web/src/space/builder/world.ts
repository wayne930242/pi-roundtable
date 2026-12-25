import type { OwnerAppOptions } from "../../app/app-options.ts";
import { type KnightHost, knightsOf, type SpaceKnight } from "../knights.ts";
import { ownSchedules } from "../schedules.ts";
import type { Id, SourceInfo } from "../types.ts";

/** What of the host a Space of this owner may name: ids and names, never what is behind them. */
export interface World {
	sources: Readonly<Record<Id, SourceInfo>>;
	knights: SpaceKnight[];
	schedules: { id: string; title: string }[];
	/** Whom an `ask` goes to, by name. */
	coordinator?: string;
	/** The host can try the code of a custom part. Without this only one that is live already stands. */
	checker?: true;
}

type Host = KnightHost &
	Pick<OwnerAppOptions, "identity" | "schedules"> & {
		spaces?: OwnerAppOptions["spaces"];
	};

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
		schedules: (await ownSchedules(host, owner)).map(({ id, title }) => ({
			id: `${id}`,
			title,
		})),
		...(name && { coordinator: name }),
		...(host.spaces?.checker && { checker: true as const }),
	};
}
