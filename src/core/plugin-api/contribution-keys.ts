import type { Contribution } from "./plugin.ts";

/** The parts a contribution may have; any other key is a mistake the host names. */
export const CONTRIBUTION_KEYS = [
	"services",
	"events",
	"http",
	"holdRules",
	"piPackages",
	"chatCommands",
	"sessionTools",
	"channels",
	"surfaces",
	"places",
	"personas",
	"backgroundTargets",
	"directChannels",
	"dashboard",
	"tools",
	"toolTiers",
	"seeds",
	"helperKinds",
	"prompt",
	"agentSelection",
	"fixedEntrySelection",
	"requiredTools",
] as const satisfies readonly (keyof Contribution)[];
