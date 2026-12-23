import type { ComponentProps } from "react";
import type { CampaignLink } from "../lib/campaign-link.ts";
import { translate as t } from "../lib/messages.ts";
import type { WorkspaceTask } from "../lib/task-workspace.ts";
import { CampaignHistory } from "./campaign-history.tsx";
import { CampaignThread } from "./campaign-thread.tsx";
import { TodoPane } from "./todo-pane.tsx";

type Thread = ComponentProps<typeof CampaignThread>;

/** The page a campaign link names: one of its to-dos, its thread, or the task's list of campaigns. */
export function CampaignPane(props: {
	routeKey: string | undefined;
	link: CampaignLink;
	/** Absent while the host or this task has no campaigns to show. */
	campaigns: ComponentProps<typeof CampaignHistory> | undefined;
	standing: Thread["standing"];
	history: Thread["history"];
	read: Thread["read"];
	retry(): void;
	tasks: readonly WorkspaceTask[] | undefined;
	/** The read is over and there is nothing here, rather than still under way. */
	missing: boolean;
	back(): void;
}) {
	const { link, campaigns } = props;
	if (!campaigns)
		return (
			<section className="task-detail">
				<button type="button" className="task-return" onClick={props.back}>
					{t("Back to task board")}
				</button>
				<p role="status">
					{props.missing ? t("Task unavailable.") : t("Loading…")}
				</p>
			</section>
		);
	if (link.todo)
		return <TodoPane key={link.taskId} link={link.todo} {...campaigns} />;
	if (!link.conversationId)
		return <CampaignHistory key={link.taskId} {...campaigns} />;
	return (
		<CampaignThread
			standing={props.standing}
			key={props.routeKey}
			cid={link.conversationId}
			{...campaigns}
			history={props.history}
			read={props.read}
			retry={props.retry}
			chat={props.tasks
				?.find((item) => item.id === link.taskId)
				?.conversations.find(
					(chat) => chat.conversationId === link.conversationId,
				)}
		/>
	);
}
