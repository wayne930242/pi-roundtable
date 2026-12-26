import { useEffect, useRef } from "react";
import { BareTextArea } from "../../components/bare-fields.tsx";
import { Icon } from "../../components/icons.tsx";
import { useGrowing } from "../../lib/growing-box.ts";
import { composingKey } from "../../lib/ime.ts";
import { useMedia } from "../../lib/media.ts";
import { translate as t } from "../../lib/messages.ts";
import { useFollow } from "../space-context.ts";
import type { Talk } from "./talk.ts";
import { unheard } from "./wording.ts";

/** The words he is writing to the Helper. They stay until they are taken, wherever he goes meanwhile. */
export function TalkBox({ talk, onSend }: { talk: Talk; onSend(): void }) {
	useFollow(talk);
	// A box unmounted during input need not receive compositionend.
	useEffect(() => () => talk.compose(false), [talk]);
	const area = useRef<HTMLTextAreaElement>(null);
	const touch = useMedia("(pointer: coarse)");
	useGrowing(area, talk.text, 160);
	const said = talk.said ?? (talk.doubt ? unheard() : "");
	return (
		<form
			className="space-tell"
			onSubmit={(event) => {
				event.preventDefault();
				onSend();
			}}
		>
			<p className="space-told" role="status">
				{said}
			</p>
			<div className="space-tell-row">
				<BareTextArea
					ref={area}
					rows={1}
					value={talk.text}
					aria-label={t("Tell the Helper")}
					placeholder={
						talk.drawn
							? t("What should be different…")
							: talk.space === null
								? t("I would like a…")
								: t("What to change…")
					}
					onChange={(event) => talk.write(event.target.value)}
					onCompositionStart={() => talk.compose(true)}
					onCompositionEnd={() => talk.compose(false)}
					onKeyDown={(event) => {
						if (
							event.key !== "Enter" ||
							event.shiftKey ||
							touch ||
							composingKey(event.nativeEvent)
						)
							return;
						event.preventDefault();
						if (!event.repeat) onSend();
					}}
				/>
				<button
					type="submit"
					className="icon-button space-send"
					aria-label={t("Send")}
					aria-busy={talk.sending || undefined}
					disabled={!talk.text.trim()}
				>
					<Icon name="send" />
				</button>
			</div>
		</form>
	);
}
