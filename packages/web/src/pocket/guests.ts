import type { TransactionSQL } from "bun";
import { agentRoomKey } from "pi-roundtable";
import { missing } from "../app/task-http.ts";
import type { HandoffHost } from "../app/work-handoff.ts";
import type { PocketAccess } from "./access.ts";
import type { Guest } from "./knight-store.ts";

type Owner = Pick<PocketAccess, "scope" | "identity" | "veto">;

/** Which knights an owner may have beside a note: the active ones whose rooms they can talk in,
 * fixed entries included, temp knights not. Each comes with its birth, so a later knight of the
 * same name is another one. */
export class Guests {
	constructor(private readonly app: HandoffHost) {}

	async #room(name: string) {
		const { host, rooms } = this.app;
		const agent = host.agents.directory.agent(name);
		if (agent?.status !== "active" || agent.parent !== undefined) return false;
		const key = agentRoomKey(host.surface, name);
		return (
			!host.registry.isHostRoom(key) &&
			!(await host.excluded?.(key)) &&
			(await rooms.resolve(key))?.kind === "agent"
		);
	}

	/** The births of those of `names` that may be invited now. */
	async births({ scope, identity }: Owner, names: Iterable<string>) {
		const births = new Map<string, string>();
		const agents: string[] = [];
		for (const name of new Set(names))
			if (await this.#room(name)) agents.push(name);
		if (!agents.length) return births;
		const sources = await this.app.host.agents.workSources?.({
			ownerId: scope.owner,
			identity,
			agents,
			groups: [],
		});
		if (sources?.teamId !== scope.team) return births;
		for (const { name, parent, createdAt } of sources.rooms)
			if (parent === null) births.set(name, createdAt);
		return births;
	}

	/** Holds the owner's grant and this very knight, active, until the transaction ends. */
	lock({ scope, identity, veto }: Owner, { agent, born }: Guest) {
		return async (tx: TransactionSQL) => {
			const { agents } = this.app.host;
			if (
				!(await agents.lockWorkSource?.(tx, {
					ownerId: scope.owner,
					identity,
					definition: {
						kind: "agent",
						name: agent,
						createdAt: born,
						status: "active",
					},
				})) ||
				veto()
			)
				throw missing();
		};
	}
}
