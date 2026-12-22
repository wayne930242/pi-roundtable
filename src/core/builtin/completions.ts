import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import { COMPLETIONS } from "../plugin-api/services.ts";
import { completions } from "../runtime/completions.ts";

/** Provides `COMPLETIONS`: single model calls on the host's model login. */
export function completionsPlugin(
	modelRuntime: ModelRuntime,
): RoundtablePlugin {
	return {
		name: "completions",
		provides: [COMPLETIONS],
		setup: ({ services }) => {
			services.provide(COMPLETIONS, completions(modelRuntime));
			return {};
		},
	};
}
