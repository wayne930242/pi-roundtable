import { AgentError } from "../domain/errors.ts";
import type { Routes } from "./routes.ts";
import { coordinatorOf, entryChannelOf } from "./team-keys.ts";
import type { TeamPosts } from "./team-posts.ts";
import type { TeamTurnsOptions } from "./team-turn-types.ts";

/** Post the assistant's notice in the coordinator's entry channel or primary room. */
export async function announce(
	options: TeamTurnsOptions,
	routes: Routes,
	posts: TeamPosts,
	text: string,
): Promise<void> {
	const { store, places } = options;
	const entryChannel = entryChannelOf(places, options);
	const coordinator = coordinatorOf(store, places, options);
	if (!coordinator)
		throw new AgentError(
			entryChannel === undefined
				? "no active coordinator"
				: "no active agent in the entry channel",
		);
	const home = entryChannel ?? routes.primary(coordinator.name);
	if (!home) throw new AgentError(`${coordinator.name} has no room to post in`);
	await posts.post(home, coordinator, { chunks: posts.chunks(home, text) });
}
