import type { OwnerAppOptions } from "../../app/app-options.ts";
import { type KnightHost, knightsOf, type SpaceKnight } from "../knights.ts";
import { ownSchedules } from "../schedules.ts";
import type { Id, SourceInfo } from "../types.ts";

/** What of the host a Space of this owner may name: ids and names, never what is behind them. */
export interface World {
	sources: Readonly<Record<Id, SourceInfo>>;
	knights: SpaceKnight[];
	schedules: { id: string; title: string }[];
}

type Host = KnightHost &
	Pick<OwnerAppOptions, "identity" | "schedules"> & {
		spaces?: OwnerAppOptions["spaces"];
	};

export async function worldOf(host: Host, owner: string): Promise<World> {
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
	};
}
