export interface CampaignLink {
	taskId: string;
	conversationId?: string;
}
export type CampaignMode = "followup" | "again";
export interface CampaignSearch {
	query: string;
	include: boolean;
	expanded?: string;
	depth: Map<string, number>;
}

export function campaignKey(taskId: string, conversationId?: string) {
	return `campaigns:${taskId}${conversationId ? `:${conversationId}` : ""}`;
}

/** Both keys are ledger identifiers, never a page position or a search hit. */
export function campaignLink(key?: string): CampaignLink | undefined {
	const parts = /^campaigns:([\w-]+)(?::([\w-]+))?$/.exec(key ?? "");
	return parts?.[1]
		? { taskId: parts[1], conversationId: parts[2] }
		: undefined;
}
