import { useState, useSyncExternalStore } from "react";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import { signal } from "../lib/signal.ts";
import { targetKey, targetOf } from "../lib/task-view.ts";
import type {
	TaskConversation,
	TaskTarget,
	TaskWorkspaceProps,
} from "../lib/task-workspace.ts";
import { TextArea } from "./fields.tsx";
import { Icon } from "./icons.tsx";

interface Draft {
	text: string;
	status: "editing" | "sending" | "failed";
}

/** Keep pending sends here, above both panes: switching or navigating back doesn't cancel an acknowledgement. */
export function useTaskDrafts(
	onSend: TaskWorkspaceProps["onSend"],
	onFirst: TaskWorkspaceProps["onFirst"],
) {
	const [drafts] = useState(() => new Map<string, Draft>());
	const [changed] = useState(signal);
	function setDraft(key: string, draft?: Draft) {
		if (draft?.text) drafts.set(key, draft);
		else drafts.delete(key);
		changed.emit();
	}
	return (
		chat: TaskConversation | Omit<TaskTarget, "conversationId">,
		reopen: boolean,
	) => {
		const linked = "conversationId" in chat;
		const key = linked
			? targetKey(chat)
			: JSON.stringify([chat.taskId, chat.assignmentVersion]);
		const read = () => drafts.get(key);
		const send = async () => {
			const draft = read();
			if (!draft?.text.trim() || draft.status === "sending") return;
			const text = draft.text;
			const pending: Draft = { text, status: "sending" };
			setDraft(key, pending);
			let accepted = false;
			let sentKey = key;
			try {
				if (linked)
					accepted = await onSend({
						...targetOf(chat),
						kind:
							reopen || (!onFirst && chat.state === "paused")
								? "resume"
								: "send",
						text,
					});
				else if (onFirst)
					accepted = await onFirst(text, (target) => {
						// The list can reveal this conversation before allocation returns.
						// If it already has a draft or send, settle only the unlinked draft.
						const destination = targetKey(target);
						if (read() !== pending || drafts.has(destination)) return;
						sentKey = destination;
						drafts.delete(key);
						setDraft(sentKey, pending);
					});
			} catch {
				// A failed request and an explicit refusal both leave the original draft for retry.
			} finally {
				if (drafts.get(sentKey) === pending)
					setDraft(sentKey, accepted ? undefined : { text, status: "failed" });
			}
		};
		return {
			read,
			subscribe: changed.subscribe,
			send,
			edit: (value: string) => {
				if (read()?.status !== "sending")
					setDraft(key, { text: value, status: "editing" });
			},
		};
	};
}

/** Only a receipt binds a first send to a link. For a draft left behind by Start,
 * a lost receipt, or someone else's allocation, the owner chooses the destination. */
export function FirstDraft({
	chat,
	draft,
	writable,
}: {
	chat: TaskConversation;
	draft: ReturnType<typeof useTaskDrafts>;
	writable: boolean;
}) {
	const source = draft(
		{ taskId: chat.taskId, assignmentVersion: chat.assignmentVersion },
		false,
	);
	const destination = draft(chat, false);
	const saved = useSyncExternalStore(
		source.subscribe,
		source.read,
		source.read,
	);
	const current = useSyncExternalStore(
		destination.subscribe,
		destination.read,
		destination.read,
	);
	if (!saved || saved.status === "sending") return null;
	return (
		<div className="task-unlinked">
			<details>
				<summary>{t("First message draft")}</summary>
				<p>{saved.text}</p>
			</details>
			{writable && !current && (
				<button
					type="button"
					className="secondary"
					onClick={() => {
						if (destination.read() || source.read() !== saved) return;
						destination.edit(saved.text);
						source.edit("");
					}}
				>
					{t("Restore draft")}
				</button>
			)}
		</div>
	);
}

export function TaskComposer({
	chat,
	draft,
	reopen = false,
	disabled = false,
}: {
	chat: TaskConversation | Omit<TaskTarget, "conversationId">;
	reopen?: boolean;
	disabled?: boolean;
	draft: ReturnType<typeof useTaskDrafts>;
}) {
	const { subscribe, read, edit, send } = draft(chat, reopen);
	const { text, status } = useSyncExternalStore(subscribe, read, read) ?? {
		text: "",
		status: "editing",
	};
	const started = "conversationId" in chat && chat.invoked !== false;
	const paused = started && chat.state === "paused";
	const label = started
		? t("Continue “{title}”…", { title: chat.title })
		: t("Send the first message…");
	return (
		<footer className="task-footer">
			{status === "failed" ? (
				<p role="alert">
					{t(
						"Check the conversation before trying again. If the message was not sent, you can use this draft.",
					)}
				</p>
			) : (
				paused && (
					<p>
						<Icon name="moon" size={17} />
						{t(
							"Viewing does not wake {name}. Send a message to resume this conversation.",
							{ name: chat.agent.name },
						)}
					</p>
				)
			)}
			<form
				className="task-composer"
				onSubmit={(event) => {
					event.preventDefault();
					if (!disabled) void send();
				}}
			>
				<TextArea
					rows={1}
					value={text}
					aria-label={label}
					placeholder={label}
					readOnly={status === "sending" || disabled}
					onChange={(event) => edit(event.currentTarget.value)}
					onKeyDown={(event) => {
						if (
							event.key !== "Enter" ||
							event.shiftKey ||
							composingKey(event.nativeEvent) ||
							(typeof matchMedia === "function" &&
								matchMedia("(pointer: coarse)").matches)
						)
							return;
						event.preventDefault();
						if (!event.repeat && !disabled) void send();
					}}
				/>
				<button
					type="submit"
					disabled={disabled || status === "sending" || !text.trim()}
				>
					{status === "sending"
						? t("Sending…")
						: reopen
							? t("Reopen and send")
							: paused
								? t("Wake and send")
								: t("Send")}
				</button>
			</form>
		</footer>
	);
}
