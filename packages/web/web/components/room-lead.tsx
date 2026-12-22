import type { CharacterSpec } from "pi-roundtable/characters";
import type { RoomView } from "../../src/api-types.ts";
import { openAgentSheet } from "../lib/agent-sheet.ts";
import { useRoomState } from "../lib/characters.ts";
import { translate as t } from "../lib/messages.ts";
import { hrefFor } from "../lib/router.ts";
import { PageCharacter } from "./character.tsx";
import { HeaderPicture } from "./header-picture.tsx";
import { Icon } from "./icons.tsx";

/** The start of a room's header: the way back, the picture, the name and what the room is doing. */
export function RoomLead(props: {
	roomKey: string;
	name: string;
	view: RoomView | undefined;
	/** A thread wears its parent room's character. */
	parent: RoomView | undefined;
	character: CharacterSpec | undefined;
	typing: boolean;
	primary: boolean;
	workspace: boolean;
	back: { href: string; label: string };
	openDrawer: (() => void) | undefined;
}) {
	const { name, view, primary, workspace } = props;
	const state = useRoomState(props.roomKey);
	const agentName = view?.kind === "agent" ? view.name : undefined;
	return (
		<>
			{primary ? null : (
				<a
					className="icon-button room-back"
					href={props.back.href}
					aria-label={props.back.label}
				>
					<Icon name="back" />
				</a>
			)}
			<HeaderPicture open={props.openDrawer}>
				<PageCharacter
					spec={props.character}
					name={props.parent?.name ?? view?.name ?? name}
					size={primary ? 36 : 44}
					state={state}
					label={name}
				/>
			</HeaderPicture>
			<div className="room-title">
				<h1>
					{agentName ? (
						<button
							type="button"
							className="room-name"
							aria-haspopup="dialog"
							title={t("Edit knight")}
							onClick={() => openAgentSheet(agentName)}
						>
							{name}
						</button>
					) : (
						name
					)}
					{view?.muted ? (
						<Icon
							name="bell-off"
							size={14}
							className="room-muted"
							role="img"
							aria-hidden={false}
							aria-label={t("Notifications are off")}
						/>
					) : null}
				</h1>
				<span
					className="room-status"
					data-entry={(workspace && view?.fixedEntry) || undefined}
					data-working={props.typing || undefined}
				>
					{workspace && view?.fixedEntry && `${t("Fixed entry")} · `}
					{view?.helper ? (
						<>
							{t("Temp knight")} ·{" "}
							<a href={hrefFor("room", view.helper.parent)}>
								{t("Made by {name}", { name: view.helper.parentName })}
							</a>
						</>
					) : view?.kind === "thread" ? (
						view.closed ? (
							t("Thread · finished")
						) : props.typing ? (
							t("Working…")
						) : (
							t("Thread · read-only")
						)
					) : view?.readOnly ? (
						t("Read-only")
					) : props.typing ? (
						t("Working…")
					) : view?.home && !workspace ? (
						t("Home")
					) : (
						t("Idle")
					)}
				</span>
			</div>
		</>
	);
}
