import { useEffect, useRef, useState } from "react";
import { useSelector } from "../lib/app-store.ts";
import { onReplyAsked } from "../lib/drafts.ts";
import { translate as t } from "../lib/messages.ts";
import { useReadReporting } from "../lib/read-reporting.ts";
import { ReaderContext, useReader } from "../lib/reply-jump.ts";
import { loadOlderMessages, olderPageOf, RoomLog } from "./room-log.tsx";
import { Sheet } from "./sheet.tsx";

/** The room's whole message list, as the open log sheet holds it: what stands in view counts as read. */
function LogBody(props: {
	roomKey: string;
	loaded: boolean;
	error: string | undefined;
}) {
	const { loaded, error } = props;
	const room = useSelector((state) => state.rooms[props.roomKey]);
	const [older, setOlder] = useState(false);
	const scroller = useRef<HTMLDivElement>(null);
	useReadReporting(props.roomKey, scroller);
	const reader = useReader({ older: olderPageOf(props.roomKey) });
	// Opening the log lands on the newest.
	useEffect(() => {
		if (loaded)
			scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
	}, [loaded]);
	return (
		<div className="scene-log" ref={scroller}>
			{error ? <p className="failure-text">{error}</p> : null}
			{room?.more ? (
				<button
					type="button"
					className="secondary older"
					disabled={older}
					onClick={async () => {
						setOlder(true);
						await loadOlderMessages(props.roomKey);
						setOlder(false);
					}}
				>
					{older ? t("Loading…") : t("Load earlier messages")}
				</button>
			) : null}
			<ReaderContext.Provider value={reader}>
				<RoomLog roomKey={props.roomKey} enterAfter={undefined} quotable />
			</ReaderContext.Provider>
		</div>
	);
}

/** The sheet that holds the room's whole message list, over the scene; its body is there only while it is open. */
export function LogSheet(props: {
	roomKey: string;
	open: boolean;
	loaded: boolean;
	error: string | undefined;
	onClose(): void;
	/** A message in it is to be replied to: the sheet makes way for the box. */
	onReply(): void;
	/** The box a reply is typed in, which takes the focus once the sheet is gone. */
	box(): HTMLElement | null;
	name: string;
}) {
	const { roomKey, open } = props;
	const replying = useRef(false);
	const reply = useRef(props.onReply);
	reply.current = props.onReply;
	useEffect(() => {
		if (!open) return;
		replying.current = false;
		return onReplyAsked(roomKey, () => {
			replying.current = true;
			reply.current();
		});
	}, [roomKey, open]);
	return (
		<Sheet
			open={open}
			restoreFocus={() => (replying.current ? props.box() : null)}
			title={`${props.name} · ${t("Log")}`}
			onClose={props.onClose}
		>
			<LogBody roomKey={roomKey} loaded={props.loaded} error={props.error} />
		</Sheet>
	);
}
