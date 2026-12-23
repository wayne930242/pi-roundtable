import type { ToolContribution } from "pi-roundtable";
import { type WebhooksSlot, webhookTools } from "./webhooks/tools.ts";

/** Where the plugin's tools find what they work with; empty until the plugin has set up. */
export interface ToolSlots {
	webhooks: WebhooksSlot;
}

export const toolSlots = (): ToolSlots => ({ webhooks: {} });

/** The tools of a console that serves the rooms. */
export const webTools = ({ webhooks }: ToolSlots): ToolContribution[] =>
	webhookTools(webhooks);
