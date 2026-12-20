import { type PluginContext, SKILLS } from "pi-roundtable";
import type { ConsoleFeatures } from "./features.ts";

// An agent's skills are chosen from what the Skills pane lists when the host supplies it, else from the addon's own catalog.
export function webSkills(
	services: PluginContext["services"],
	features: ConsoleFeatures | undefined,
) {
	const skillRegistry = services.find(SKILLS);
	return skillRegistry
		? {
				catalog: () =>
					features?.skills
						? features.skills.catalog()
						: skillRegistry.catalog(),
				carried: (agent: string) => skillRegistry.carried(agent).skills,
				attach: (
					agent: string,
					add: readonly string[],
					remove: readonly string[],
				) => skillRegistry.attach(agent, add, remove),
				documents: skillRegistry,
				groups: skillRegistry,
			}
		: undefined;
}
