import type { ClientFrame, RefusalCode } from "../api-types.ts";
import type { Viewer } from "../web-app.ts";
import { sameCardViewer } from "./card-viewer.ts";
import type { Answerer, OwnerDesk } from "./desk.ts";
import type { LiveAdmission } from "./live-approval-access.ts";
import { type SocketRouteOptions, viewerOfSocket } from "./socket-options.ts";
import type { AppSocket, Sockets } from "./sockets.ts";

/** Pin the waiting generation before socket authentication can cross grace. */
export function capturePress(desk: OwnerDesk, frame: ClientFrame) {
	if (frame.type === "approval_stop")
		return desk.managed?.capture(frame.prompt, "stop", frame.room);
	if (frame.type === "approval" && "liveApprovals" in desk)
		return (
			desk.managed?.capture(
				frame.prompt,
				frame.approved ? "approve" : "decline",
			) ?? desk.liveApprovals?.native(frame.prompt, frame.approved)
		);
}

type CardLogin = Omit<LiveAdmission, "who">;

export function cardLogin(connection: AppSocket): Omit<LiveAdmission, "who"> {
	// Another frame can refresh this socket while admission awaits a reservation.
	const viewer = {
		...viewerOfSocket(connection),
		roles: [...connection.roles],
	};
	return {
		session: connection.session,
		expiresAt: connection.expiresAt,
		watchSession: connection.watchSession,
		veto: () =>
			connection.gated ||
			connection.recheck === undefined ||
			!sameCardViewer(viewer, viewerOfSocket(connection)),
	};
}

export function cardPressLogin(
	connection: AppSocket,
	sockets: Sockets,
): CardLogin {
	return {
		...cardLogin(connection),
		socket: {
			get relinked() {
				return connection.relinked;
			},
			relink: () => sockets.relink(connection),
		},
	};
}

/**
 * An answer to a card: who may give it is the card's own audience (the turn's speaker, the
 * named approvers, the owners where the scope escalates), which the room's access cannot widen.
 * A card of a host room is first something the person must be able to read; a card of an agent
 * room is the owners'.
 */
export async function answerCard(
	options: Pick<SocketRouteOptions, "desk" | "registry">,
	who: Answerer,
	frame: Extract<
		ClientFrame,
		{ type: "approval" | "approval_stop" | "answer" | "answers" | "cancel" }
	>,
	login?: CardLogin,
	press = capturePress(options.desk, frame),
): Promise<RefusalCode | undefined> {
	const { desk, registry } = options;
	if (press) return login ? press({ ...login, who }) : "forbidden";
	if (frame.type === "approval_stop") return "unknown_prompt";
	const room = desk.roomOf(frame.prompt);
	if (room !== undefined) {
		if (registry.isHostRoom(room)) {
			const viewer: Viewer = {
				principalId: who.principalId,
				speakerId: who.speakerId,
				tier: who.tier,
				roles: who.roles ?? [],
				name: who.name,
			};
			if (
				!(await registry.access.read(viewer, room)) ||
				login?.socket?.relinked
			)
				return "unknown_prompt";
		} else if (who.tier !== "owner") return "forbidden";
	}
	switch (frame.type) {
		case "approval":
			return needsActor(desk, who, frame.prompt)
				? "forbidden"
				: desk.approve(who, frame.prompt, frame.approved);
		case "answer":
			return needsActor(desk, who, frame.prompt)
				? "forbidden"
				: desk.answer(who, frame.prompt, frame.answer);
		case "answers":
			return needsActor(desk, who, frame.prompt)
				? "forbidden"
				: desk.answers(who, frame.prompt, frame.answers, frame.note);
		case "cancel":
			return desk.cancel(who, frame.prompt);
	}
}

/**
 * Whether this answer cannot be taken: a late card's answer starts a turn written as the
 * answerer, which needs the actor their credential vouched for. Refused up front, the card
 * stays open for someone who has one rather than closing on an answer that goes nowhere.
 */
function needsActor(desk: OwnerDesk, who: Answerer, prompt: string): boolean {
	return !who.actor && desk.isLate(prompt);
}
