import { createContext } from "react";
import { type CampaignLink, campaignKey, todoKey } from "./campaign-link.ts";

/** What a task's page can show under its head, each at its own address. */
export type PageTab = "talk" | "about" | "campaigns" | "completed";

export const aboutLink = (key: string | undefined): string | undefined =>
	/^overview:([\w-]+)$/.exec(key ?? "")?.[1];

export function tabKey(tab: PageTab, taskId: string): string {
	switch (tab) {
		case "talk":
			return `task:${taskId}`;
		case "about":
			return `overview:${taskId}`;
		case "campaigns":
			return campaignKey(taskId);
		case "completed":
			return todoKey({ kind: "completed", taskId });
	}
}

/** The tab an address opens; none for one campaign or one to-do, which is a page of its own. */
export function tabOf(
	about: string | undefined,
	campaign: CampaignLink | undefined,
): PageTab | undefined {
	if (about !== undefined) return "about";
	if (!campaign) return "talk";
	if (campaign.todo)
		return campaign.todo.kind === "completed" ? "completed" : undefined;
	return campaign.conversationId === undefined ? "campaigns" : undefined;
}

/** A tab's content stands under the page's own head, and draws no heading, menu or tabs itself. */
export const UnderHead = createContext(false);
