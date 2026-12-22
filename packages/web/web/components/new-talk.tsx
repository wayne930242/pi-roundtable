import { useSyncExternalStore } from "react";
import { translate as t } from "../lib/messages.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { MessageMarkdown } from "./message-markdown.tsx";
import { PageLead } from "./page-lead.tsx";
import { Talk } from "./talk.tsx";
import { TalkComposer } from "./talk-composer.tsx";
import { useTaskDrafts } from "./task-composer.tsx";

/** An empty conversation with a knight: nothing is made of it until the first message is sent. */
export function NewTalk({
	flow,
	assignee,
	close,
}: {
	flow: string;
	assignee: string;
	/** Back to the sheet it was opened from. */
	close(): void;
}) {
	const context = useHandoff();
	const rule = context?.rules.find((one) => one.name === assignee);
	const name = rule?.displayName || assignee;
	const draft = useTaskDrafts(
		() => false,
		context?.writes.direct(assignee, flow),
	)({ taskId: flow, assignmentVersion: 0 }, false);
	const written = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
	const sent = written?.status === "sending" ? written.text : undefined;
	return (
		<section
			className="task-detail task-page"
			data-primary=""
			aria-label={t("New chat")}
		>
			<PageLead
				back={{ name: t("New task"), go: close }}
				agent={{ name: assignee, spec: rule?.character }}
				title={t("New chat")}
				who={name}
				note={t("Not started")}
			/>
			<Talk
				place={flow}
				earlier={false}
				older={async () => undefined}
				turns={
					sent === undefined
						? []
						: [
								{
									id: "sending",
									kind: "mine",
									author: t("You"),
									pending: true,
									body: <MessageMarkdown source={sent} />,
								},
							]
				}
			>
				{sent === undefined && (
					<p className="talk-empty">
						{rule
							? t(
									"The knight starts, and the task appears in the list, when you send the first message.",
								)
							: t("That knight is no longer available. Choose another.")}
					</p>
				)}
			</Talk>
			<TalkComposer
				hint={t("Send the first message…")}
				draft={written}
				edit={draft.edit}
				send={() => void draft.send()}
				lock="create"
				says={context?.writes.madeBefore}
				hold={!rule || context?.writes.busy.has("create")}
			/>
		</section>
	);
}
