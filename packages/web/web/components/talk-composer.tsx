import { type ReactNode, useContext, useRef } from "react";
import { useGrowing } from "../lib/growing-box.ts";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import type { TaskDraft } from "../lib/work-return.ts";
import { BareTextArea } from "./bare-fields.tsx";
import { Icon } from "./icons.tsx";
import { SendNote, SendNotes } from "./send-note.tsx";

/** The tallest the box grows; the stylesheet's `max-height` matches it. */
const MAX_HEIGHT = 200;

/** The box to go on in a conversation opened from the task column, drawn as a room's own box. */
export function TalkComposer(props: {
	hint: string;
	draft: TaskDraft | undefined;
	edit(text: string): void;
	send(): void;
	/** What its send is locked by. */
	lock?: string | undefined;
	/** Why words that did not go out are back, where that is known better. */
	says?: string | undefined;
	/** Text can be written and kept, and not sent now. */
	hold?: boolean | undefined;
	maxLength?: number;
	/** What the person must know before sending. */
	children?: ReactNode;
}) {
	const { draft, hold } = props;
	const tell = useContext(SendNotes);
	const sending = draft?.status === "sending";
	// What is on its way stands among the messages, so the box is free of it.
	const text = sending ? "" : (draft?.text ?? "");
	const area = useRef<HTMLTextAreaElement>(null);
	useGrowing(area, text, MAX_HEIGHT);
	const ready = !hold && !sending && !!text.trim();
	return (
		<form
			className="composer"
			onSubmit={(event) => {
				event.preventDefault();
				if (ready) props.send();
			}}
		>
			{draft?.status === "failed" && (
				<SendNote lock={props.lock} says={props.says} />
			)}
			{props.children}
			<div className="composer-row">
				<BareTextArea
					ref={area}
					rows={1}
					value={text}
					maxLength={props.maxLength}
					placeholder={props.hint}
					aria-label={props.hint}
					enterKeyHint="send"
					readOnly={sending}
					onChange={(event) => {
						if (draft?.status === "failed") tell?.(undefined, props.lock);
						props.edit(event.currentTarget.value);
					}}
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
						if (!event.repeat && ready) props.send();
					}}
				/>
				<button
					type="submit"
					className="composer-send"
					aria-label={sending ? t("Sending…") : t("Send")}
					disabled={!ready}
				>
					<Icon name="send" size={20} />
				</button>
			</div>
		</form>
	);
}
