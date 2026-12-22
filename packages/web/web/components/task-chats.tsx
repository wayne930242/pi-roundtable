import { plural, translate as t } from "../lib/messages.ts";
import { usePane } from "../lib/pane.ts";
import {
	stateLabel,
	steadyLabel,
	targetKey,
	targetOf,
} from "../lib/task-view.ts";
import type {
	TaskConversation,
	TaskWorkspaceProps,
} from "../lib/task-workspace.ts";
import { TaskPortrait } from "./task-index.tsx";

export function ConversationList({
	chats,
	selected,
	onAction,
	previous,
}: {
	chats: TaskConversation[];
	selected?: TaskConversation;
	onAction: TaskWorkspaceProps["onAction"];
	previous: boolean;
}) {
	const word = usePane() ? steadyLabel : stateLabel;
	if (!chats.length) return null;
	return (
		<section className="task-chats">
			<h3>
				{previous ? t("Previous assignments · Read-only") : t("Conversations")}
			</h3>
			{chats.map((chat) => (
				<button
					type="button"
					className="task-chat"
					key={targetKey(chat)}
					aria-current={chat === selected ? "true" : undefined}
					onClick={() =>
						onAction({ kind: "switch", selection: targetOf(chat) })
					}
				>
					<TaskPortrait agent={chat.agent} size={28} />
					<span className="task-label">
						<span className="task-line">
							<strong className="task-clip">{chat.title}</strong>
							<span className="task-when">
								{previous
									? chat.agent.name
									: word(
											chat.invoked === false ? "ready" : chat.state,
										)}{" "}
								· {chat.updated}
							</span>
						</span>
						<span className="task-clip">
							{chat.preview || t("No messages yet.")}
						</span>
						<span className="task-clip">
							{plural(chat.messageCount, "{count} message", "{count} messages")}
							{chat.fileName && ` · ${chat.fileName}`}
						</span>
					</span>
				</button>
			))}
		</section>
	);
}
