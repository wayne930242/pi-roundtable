import type { ToolContribution } from "pi-roundtable";
import type { OwnerApp } from "./app/app.ts";
import { type WebhooksSlot, webhookTools } from "./webhooks/tools.ts";

/** Where the plugin's tools find what they work with; empty until the plugin has set up. */
export interface ToolSlots {
	webhooks: WebhooksSlot;
}

export const toolSlots = (): ToolSlots => ({ webhooks: {} });

/** The tools of a console that serves the rooms; those of the notebook and the Spaces only where the app has them. */
export const webTools = (
	{ webhooks }: ToolSlots,
	app: Pick<OwnerApp, "pocket" | "spaces"> | undefined,
): ToolContribution[] => [
	...webhookTools(webhooks),
	...(app?.pocket?.tools() ?? []),
	...(app?.spaces?.tools() ?? []),
];
