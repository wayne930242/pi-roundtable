import type { TaskStatusCardView } from "../../src/api-types.ts";
import { useWaiting } from "../lib/approvals.ts";
import { waitsIn } from "../lib/column-rows.ts";
import { ago, when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { usePane } from "../lib/pane.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { type TaskState, taskWords } from "../lib/task-view.ts";
import { nextWords, turnState } from "../lib/task-words.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { PageCharacter } from "./character.tsx";
import { Icon, type IconName } from "./icons.tsx";

function statusLabel(status: TaskStatusCardView["status"]): [IconName, string] {
	switch (status) {
		case "running":
			return ["sparkle", t("In progress")];
		case "using-tool":
			return ["skills", t("Using a tool")];
		case "writing":
			return ["notes", t("Writing")];
		case "waiting":
			return ["rooms", t("Waiting for your answer")];
		case "blocked":
			return ["lock", t("Blocked")];
		case "idle":
			return ["schedules", t("Idle")];
		case "stopped":
			return ["stop", t("Stopped")];
		case "done":
			return ["check", t("Done")];
		case "archived":
			return ["archive", t("Archived")];
		case "reassigned":
			return ["refresh", t("Reassigned")];
	}
}

const cardState = (status: TaskStatusCardView["status"]): TaskState =>
	status === "done"
		? "completed"
		: status === "archived"
			? "archived"
			: turnState(status);

export function TaskStatusCard({
	card,
	now,
	timeZone,
}: {
	card: TaskStatusCardView;
	now: number;
	timeZone: string;
}) {
	const steady = !!usePane();
	const waiting = useWaiting();
	const [icon, plain] = statusLabel(card.status);
	const label =
		steady && card.status !== "reassigned"
			? taskWords({
					...(!card.readOnly && {
						...card,
						next: nextWords(card, timeZone),
					}),
					state: cardState(card.status),
					approval: !card.readOnly && waitsIn(waiting, card.conversationId),
				})
			: plain;
	/** What a knight at work does just now, after the word its row and its page have too. */
	const doing =
		steady && (card.status === "using-tool" || card.status === "writing")
			? plain
			: undefined;
	const visit = useWorkVisit();
	return (
		<li
			className="task-status"
			data-task-conversation={card.conversationId}
			data-status={card.status}
		>
			<a
				href={hrefFor("tasks", card.conversationId)}
				onClick={(event) => {
					if (
						!visit ||
						event.button ||
						event.metaKey ||
						event.ctrlKey ||
						event.altKey ||
						event.shiftKey
					)
						return;
					event.preventDefault();
					const cardMarker = crypto.randomUUID();
					visit.memory.board.homeCards.set(cardMarker, {
						taskId: card.taskId,
						conversationId: card.conversationId,
					});
					navigate("tasks", card.conversationId, { cardMarker });
				}}
			>
				<PageCharacter
					spec={card.character}
					name={card.agent}
					live={false}
					size={38}
				/>
				<span className="task-copy">
					<span className="task-heading">
						<span className="task-title">
							<strong>{card.title.trim() || t("Untitled task")}</strong> ·{" "}
							{card.agentDisplayName || card.agent}
						</span>
						<time
							dateTime={card.updatedAt}
							title={when(card.updatedAt, timeZone)}
						>
							{ago(card.updatedAt, now, timeZone)}
						</time>
					</span>
					<span className="task-detail">
						<span className="task-state">
							<Icon name={icon} size={14} />
							{label}
							{doing && ` · ${doing}`}
						</span>
						{card.conversationNumber ? (
							<span>
								{" · "}
								{t("Conversation {number}", {
									number: card.conversationNumber,
								})}
							</span>
						) : null}
						{card.detail ? <span> · {card.detail}</span> : null}
						{card.readOnly ? (
							<span className="visually-hidden">{t("Read-only")}</span>
						) : null}
					</span>
				</span>
				<Icon name="chevron" size={16} />
			</a>
		</li>
	);
}
