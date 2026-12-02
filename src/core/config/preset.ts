import { ConfigError } from "../domain/errors.ts";
import type { Tier } from "../identity/speakers.ts";
import type { ResolvedConfig, RoundtableConfig } from "./config.ts";

/** The tiers `"shared"` gives the tools a selection opens to everyone it serves. */
export const SHARED_TOOL_TIERS: Readonly<Record<string, Tier>> = {
	generate_image: "member",
	poll_create: "member",
	poll_end: "member",
};

/** The preset a configuration chose, and each setting it filled in. */
export type ResolvedPreset = NonNullable<ResolvedConfig["preset"]>;

/** The settings a preset may fill in. */
interface PresetValues {
	imageTool: NonNullable<RoundtableConfig["imageTool"]>;
	toolTiers: Record<string, Tier>;
	preset?: ResolvedPreset;
}

/**
 * The image tool's mode and the tool tiers, with the preset's defaults under what the
 * configuration wrote; without `preset`, exactly what it wrote. `"shared"` is a host many people
 * talk to, each in conversations of their own, so it needs `runner`: their shell and file tools
 * must not run on the host. Its picture and poll tools are then theirs where a selection names them.
 */
export function presetValues(config: RoundtableConfig): PresetValues {
	const written = config.toolTiers ?? {};
	if (config.preset !== "shared")
		return {
			imageTool: config.imageTool ?? "every-selection",
			toolTiers: written,
		};
	if (!config.runner)
		throw new ConfigError(
			'config runner: required by preset: "shared", whose conversations run bash, read, edit and write in the runner\'s container. Add runner: { driver: "socket", socket } beside a sidecar or { driver: "docker", image }, or remove preset.',
		);
	const set: string[] = [];
	if (config.imageTool === undefined) set.push('imageTool: "selected"');
	const tiers = Object.entries(SHARED_TOOL_TIERS).filter(
		([tool]) => written[tool] === undefined,
	);
	for (const [tool, tier] of tiers)
		set.push(`toolTiers.${tool}: ${JSON.stringify(tier)}`);
	return {
		imageTool: config.imageTool ?? "selected",
		toolTiers: { ...Object.fromEntries(tiers), ...written },
		preset: { name: "shared", set },
	};
}
