export type TodoBoard =
	| { kind: "campaign"; taskId: string; conversationId: string }
	| { kind: "standing"; taskId: string };
export type TodoLink =
	| (TodoBoard & { id: string })
	| { kind: "completed"; taskId: string; id?: string };

export function todoKey(link: TodoLink) {
	switch (link.kind) {
		case "campaign":
			return `todo:${link.taskId}:${link.conversationId}:${link.id}`;
		case "standing":
			return `standing-todo:${link.taskId}:${link.id}`;
		case "completed":
			return `completed-todos:${link.taskId}${link.id ? `:${link.id}` : ""}`;
	}
}

export interface CampaignLink {
	taskId: string;
	/** Only a main thread requests conversation history. */
	conversationId?: string;
	todo?: TodoLink;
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
	const item = /^todo:([\w-]+):([\w-]+):([\w-]+)$/.exec(key ?? "");
	if (item?.[1] && item[2] && item[3]) {
		const taskId = item[1];
		return {
			taskId,
			todo: { kind: "campaign", taskId, conversationId: item[2], id: item[3] },
		};
	}
	const standing = /^standing-todo:([\w-]+):([\w-]+)$/.exec(key ?? "");
	if (standing?.[1] && standing[2])
		return {
			taskId: standing[1],
			todo: { kind: "standing", taskId: standing[1], id: standing[2] },
		};
	const done = /^completed-todos:([\w-]+)(?::([\w-]+))?$/.exec(key ?? "");
	if (done?.[1])
		return {
			taskId: done[1],
			todo: {
				kind: "completed",
				taskId: done[1],
				...(done[2] && { id: done[2] }),
			},
		};
	const parts = /^campaigns:([\w-]+)(?::([\w-]+))?$/.exec(key ?? "");
	return parts?.[1]
		? { taskId: parts[1], conversationId: parts[2] }
		: undefined;
}
