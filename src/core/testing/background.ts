import { agentInbox } from "../builtin/agent-inbox.ts";
import type {
	BackgroundRunsAs,
	BackgroundTurn,
	ConversationPort,
} from "../contract/channels.ts";
import type { SurfacePort } from "../contract/surface.ts";
import type { Logger } from "../kernel/log.ts";
import { ConversationBackgroundTurns } from "../modules/background/background-turns.ts";
import type { Schedule } from "../modules/schedules/schedule-store.ts";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import {
	AGENT_INBOX,
	AGENTS,
	BACKGROUND_TURNS,
} from "../plugin-api/services.ts";
import type { ServiceRegistry } from "../registry/services.ts";

/** The host's real background and inbox paths unless the test or the plugin gives its own. */
export function presetBackground({
	plugin,
	given,
	services,
	conversations,
	surfaces,
	logger,
}: {
	plugin: RoundtablePlugin;
	given: ReadonlyMap<string, unknown>;
	services: ServiceRegistry;
	conversations: ConversationPort;
	surfaces: SurfacePort;
	logger: Logger;
}) {
	const missing = (id: string) =>
		!given.has(id) && !plugin.provides?.some((key) => key.id === id);
	const assistant = "Assistant";
	if (missing(BACKGROUND_TURNS.id))
		services.preset(
			BACKGROUND_TURNS,
			new ConversationBackgroundTurns({
				conversations,
				system: { id: "assistant", name: assistant },
				logger,
			}),
		);
	if (missing(AGENT_INBOX.id))
		services.preset(
			AGENT_INBOX,
			agentInbox({
				server: () => services.find(AGENTS),
				conversations,
				surfaces,
				logger,
				assistant,
			}),
		);
}

/** A conversation port's `runsAs` for tests: every turn runs as its author, at its own tier. */
export async function runsAsAuthor(
	turn: BackgroundTurn,
): Promise<BackgroundRunsAs> {
	const { author, tier } = turn;
	return {
		speaker: {
			id: author.id,
			name: author.name,
			tier,
			principalId: author.principalId,
		},
	};
}

/** A scheduled runner's `runsAs` for tests: every schedule runs as its creator, at the tier it was set at. */
export async function runsAsCreator(
	schedule: Schedule,
): Promise<BackgroundRunsAs> {
	return {
		speaker: {
			id: schedule.createdById,
			name: schedule.createdByName,
			tier: schedule.createdTier,
			principalId: schedule.createdById,
		},
	};
}
