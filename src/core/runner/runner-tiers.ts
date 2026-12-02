import { type Tier, tierAtLeast } from "../identity/speakers.ts";
import { SHELL_TOOLS } from "../modules/host-shell/shell-policy.ts";
import type { ToolTiers } from "../runtime/tool-tiers.ts";

const SHELL: ReadonlySet<string> = new Set(SHELL_TOOLS);

/**
 * The tiers of a session the runner serves: `bash`, `read`, `edit` and `write` need `minTier`
 * (`runner.minTier`), whatever the host's tiers say of them on its own machine; every other tool
 * needs what `base` says. The turn's tools and the held-action gate read the same view, so a
 * speaker who may use a runner tool may also approve its held call.
 */
export function runnerTiers(base: ToolTiers, minTier: Tier): ToolTiers {
	const tierOf = (tool: string): Tier =>
		SHELL.has(tool) ? minTier : base.minTier(tool);
	return {
		minTier: tierOf,
		allows: (tier, tool) => tierAtLeast(tier, tierOf(tool)),
	};
}
