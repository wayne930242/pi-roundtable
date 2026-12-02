import type { AgentSessions } from "../contract/runtime.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { AgentTurnScope } from "../domain/sessions.ts";
import type { Logger } from "../kernel/log.ts";
import type { HoldContext } from "../plugin-api/holds.ts";
import type { ToolTiers } from "../runtime/tool-tiers.ts";
import type { WorkspaceRoots } from "../shared/workspace-files.ts";
import { RUNNER_WORKSPACES } from "./protocol.ts";
import { runnerWorkspaceFiles } from "./runner-files.ts";
import { runnerHoldContext } from "./runner-holds.ts";
import type { RunnerPort } from "./runner-port.ts";
import { runnerTiers } from "./runner-tiers.ts";
import type { RunnerBinding } from "./runner-tools.ts";
import {
	type RunnerSettings,
	runnerConversationId,
	runnerWorkspace,
} from "./settings.ts";

/** The runner as the runtime's sessions use it, when the host configures one. */
export interface RunnerSessions {
	settings: RunnerSettings;
	/** The runner's client, read when a session is built. */
	port(): RunnerPort;
	/** Where the runner keeps the workspaces; only a test names another place. */
	root?: string;
}

/**
 * Whether the runner serves a session: every session but the owners' own, which keep the host's
 * shell: the owner's conversations (kind `"owner"`), and an agent's conversation only the owners
 * reach (`ownersOnly`, such as its room on the web app). Not an agent's on a chat-only host, which
 * has no shell at all.
 */
export function runnerServes(
	session: { agent: boolean; kind: string; ownersOnly?: boolean },
	chatOnly: boolean,
): boolean {
	if (!session.agent) return session.kind !== "owner";
	return !chatOnly && session.ownersOnly !== true;
}

/**
 * Where the runner runs the tools of a session of `kind`, an agent's or not, whose conversation's
 * home is `home`; undefined without a runner or for a session it does not serve. An agent's turns
 * work in the home `agents.runnerHome` names (a temp knight's origin's), else in `home`; an agent
 * conversation `agents.ownersOnly` names is the host's.
 */
export function runnerPlace(
	runner: RunnerSessions | undefined,
	session: {
		agent: AgentTurnScope | undefined;
		kind: string;
		home: ChannelKey;
	},
	chatOnly: boolean,
	agents: Pick<AgentSessions, "runnerHome" | "ownersOnly"> | undefined,
): RunnerBinding | undefined {
	const { agent, kind, home } = session;
	const ownersOnly =
		agent !== undefined && agents?.ownersOnly?.(agent) === true;
	if (
		!runner ||
		!runnerServes({ agent: agent !== undefined, kind, ownersOnly }, chatOnly)
	)
		return undefined;
	return runnerBinding(runner, (agent && agents?.runnerHome?.(agent)) ?? home);
}

/** The runner's place for the conversation whose home channel is `home`. */
export function runnerBinding(
	runner: RunnerSessions,
	home: ChannelKey,
): RunnerBinding {
	const { maxFileBytes, maxOutputBytes, commandTimeoutMs, keepDays, minTier } =
		runner.settings;
	return {
		...runnerWorkspace(home, runner.root ?? RUNNER_WORKSPACES),
		port: runner.port(),
		settings: {
			maxFileBytes,
			maxOutputBytes,
			commandTimeoutMs,
			keepDays,
			minTier,
		},
	};
}

/** The session's workspace roots in the runner, its files reached through the runner alone. */
export function runnerRoots(binding: RunnerBinding): Required<WorkspaceRoots> {
	return {
		workspace: binding.workspace,
		scratchDir: binding.scratchDir,
		files: runnerWorkspaceFiles(binding),
	};
}

/** What a session's gate needs to judge a call the runner would run. */
export function runnerGate(
	binding: RunnerBinding,
	tiers: ToolTiers,
): { context: HoldContext; tiers: ToolTiers } {
	return {
		context: runnerHoldContext(binding),
		tiers: runnerTiers(tiers, binding.settings.minTier),
	};
}

/**
 * Removes the runner workspace of a conversation being deleted, as the conversation's retention
 * does; a runner that cannot be reached is logged, and its own sweep removes the workspace once
 * it has been idle for `keepDays`.
 */
export async function removeRunnerWorkspace(
	options: { runner?: RunnerSessions; logger: Logger },
	channel: ChannelKey,
): Promise<void> {
	const { runner, logger } = options;
	if (!runner) return;
	const conversation = runnerConversationId(channel);
	try {
		if (await runner.port().removeWorkspace(conversation))
			logger.info({ channel, conversation }, "runner workspace removed");
	} catch (error) {
		logger.warn(
			{ channel, conversation, err: error },
			"runner workspace not removed; the runner's sweep removes it once idle",
		);
	}
}
