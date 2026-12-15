import { useState, useSyncExternalStore } from "react";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import { signal } from "../lib/signal.ts";
import { targetKey, targetOf } from "../lib/task-view.ts";
import type {
	TaskConversation,
	TaskWorkspaceProps,
} from "../lib/task-workspace.ts";
import { TextArea } from "./fields.tsx";
import { Icon } from "./icons.tsx";

interface Draft {
	text: string;
	status: "editing" | "sending" | "failed";
}

/** Keep pending sends here, above both panes: switching or navigating back doesn't cancel an acknowledgement. */
export function useTaskDrafts(onSend: TaskWorkspaceProps["onSend"]) {
	const [drafts] = useState(() => new Map<string, Draft>());
	const [changed] = useState(signal);
	function setDraft(key: string, text: string, status: Draft["status"]) {
		if (text) drafts.set(key, { text, status });
		else drafts.delete(key);
		changed.emit();
	}
	return (chat: TaskConversation) => {
		const key = targetKey(chat);
		const read = () => drafts.get(key);
		const send = async () => {
			const draft = read();
			if (!draft?.text.trim() || draft.status === "sending") return;
			const text = draft.text;
			setDraft(key, text, "sending");
			let accepted = false;
			try {
				accepted = await onSend({
					...targetOf(chat),
					kind: chat.state === "paused" ? "resume" : "send",
					text,
				});
			} catch {
				// A failed request and an explicit refusal both leave the original draft for retry.
			} finally {
				setDraft(key, accepted ? "" : text, accepted ? "editing" : "failed");
			}
		};
		return {
			read,
			subscribe: changed.subscribe,
			send,
			edit: (value: string) => {
				if (read()?.status !== "sending") setDraft(key, value, "editing");
			},
		};
	};
}

export function TaskComposer({
	chat,
	draft,
}: {
	chat: TaskConversation;
	draft: ReturnType<typeof useTaskDrafts>;
}) {
	const { subscribe, read, edit, send } = draft(chat);
	const { text, status } = useSyncExternalStore(subscribe, read, read) ?? {
		text: "",
		status: "editing",
	};
	const paused = chat.state === "paused";
	const label = t("Continue “{title}”…", { title: chat.title });
	return (
		<footer className="task-footer">
			{status === "failed" ? (
				<p role="alert">{t("Message not sent. Your draft is here.")}</p>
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
					void send();
				}}
			>
				<TextArea
					rows={1}
					value={text}
					aria-label={label}
					placeholder={label}
					readOnly={status === "sending"}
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
						if (!event.repeat) void send();
					}}
				/>
				<button type="submit" disabled={status === "sending" || !text.trim()}>
					{status === "sending"
						? t("Sending…")
						: paused
							? t("Wake and send")
							: t("Send")}
				</button>
			</form>
		</footer>
	);
}
