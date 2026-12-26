import { roomHandoff } from "../domain/sessions.ts";
import type { Tier } from "../identity/speakers.ts";
import type { PollRules } from "../modules/polls/poll-rules.ts";
import { PollService, type PollTimer } from "../modules/polls/poll-service.ts";
import { PgPollStore, type PollStore } from "../modules/polls/poll-store.ts";
import { POLL_TOOLS, pollsExtension } from "../modules/polls/poll-tools.ts";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import { POLL_TARGET } from "../shared/poll-target.ts";
import { fixed } from "./session-tool.ts";

/** Every speaker may start a poll and end their own; an owner may end anyone's. */
const POLL_TIERS: Readonly<Record<string, Tier>> = Object.fromEntries(
	POLL_TOOLS.map((tool) => [tool, "member" as const]),
);

export interface PollsOptions {
	/** The host's rules over the defaults (`POLL_RULES`); for tests and hosts that hold polls tighter. */
	rules?: Partial<PollRules>;
	/** Replaces the store over the host's database; for tests. */
	store?: PollStore;
	/** Replaces the timers; for tests. */
	timer?: PollTimer;
	now?: () => Date;
}

/**
 * Native polls on the surfaces that have them (`ChatSurface.polls`): the table, the poll service,
 * `poll_create` and `poll_end` in every session (offered where a selection names them), and
 * `POLL_TARGET`, whose turns bring each poll's results back to its conversation as its starter's.
 */
export function pollsPlugin(options: PollsOptions = {}): RoundtablePlugin {
	return {
		name: "polls",
		...(options.store ? {} : { migrations: PgPollStore.migrations() }),
		setup: ({ database, conversations, surfaces, logger }) => {
			const service = new PollService({
				store: options.store ?? PgPollStore.attach(database()),
				surfaces,
				conversations,
				logger,
				...(options.rules ? { rules: options.rules } : {}),
				...(options.timer ? { timer: options.timer } : {}),
				...(options.now ? { now: options.now } : {}),
			});
			return {
				services: [
					{
						name: "polls",
						start: () => service.start(),
						beginDrain: () => service.beginDrain(),
						stop: () => service.stop(),
					},
				],
				sessionTools: [
					fixed("polls", (session) =>
						pollsExtension(
							service,
							() => session.turnChannel,
							() => session.speaker(),
							() => roomHandoff(session),
						),
					),
				],
				toolTiers: POLL_TIERS,
				backgroundTargets: [POLL_TARGET],
			};
		},
	};
}
