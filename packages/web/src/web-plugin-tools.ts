import type { ToolContribution } from "pi-roundtable";
import type { OwnerApp } from "./app/app.ts";
import { type WebhooksSlot, webhookTools } from "./webhooks/tools.ts";

/** Where the plugin's tools find what they work with; empty until the plugin has set up. */
export interface ToolSlots {
	webhooks: WebhooksSlot;
}

export const toolSlots = (): ToolSlots => ({ webhooks: {} });

/** The tools of a console that serves the rooms; the notebook's only where the app has one. */
export const webTools = (
	{ webhooks }: ToolSlots,
	app: Pick<OwnerApp, "pocket"> | undefined,
): ToolContribution[] => [
	...webhookTools(webhooks),
	...(app?.pocket?.tools() ?? []),
];
