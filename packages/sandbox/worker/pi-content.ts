import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { PiTurnContext } from "../src/pi-protocol.ts";
import type { PiWorkerToolSpec } from "./pi-tools.ts";

/** Trusted operator code baked into the image, never selected by guest input. */
export interface PiWorkerContent {
	model: { provider: string; id: string };
	prompt?: readonly string[];
	skillsDir?: string;
	brokerTools?: readonly PiWorkerToolSpec[];
	/** Explicit local tool allow-list. Built-in bash/read/edit/write stay off unless the host turns on a shell. */
	toolNames?: readonly string[];
	extensions?: (
		turn: () => PiTurnContext,
	) => { name: string; factory: ExtensionFactory }[];
}
