import type { AgentServer, Logger } from "pi-roundtable";
import type { ResolvedOptions } from "./options.ts";
import type { WebAppRegistry } from "./web-app.ts";

/** Check host capabilities when the console starts, after providers have set up. */
export function checkRegistered(
	settings: ResolvedOptions,
	webApp: WebAppRegistry,
	agents: AgentServer | undefined,
	logger: Logger,
) {
	if (
		settings.onboarding.push !== "off" &&
		(!settings.panes.includes("rooms") ||
			(settings.push.sender === "internal" && !settings.push.subject))
	)
		throw new Error(
			"web-console: onboarding.push asks people to turn push on, but push is off here. It needs the rooms pane and a push.subject (or an external sender)",
		);
	for (const provider of Object.keys(settings.onboarding.links))
		if (!webApp.prover(provider))
			throw new Error(
				`web-console: onboarding.links names ${provider}, but no plugin registered a link prover for it (WEB_APP.registerLinkProver)`,
			);
	if (
		settings.archivedHistoryOwnerId &&
		typeof agents?.archiveSources !== "function"
	)
		logger.warn(
			"web-console: archivedHistoryOwnerId is set but archived history is unavailable. Upgrade the host or use an agent server that provides AGENTS.archiveSources.",
		);
}
