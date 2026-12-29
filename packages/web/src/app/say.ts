import type { ChannelKey, InboundMessage } from "pi-roundtable";
import { PluginError } from "pi-roundtable";
import type { RoomFile, RoomMessage } from "../api-types.ts";
import type { Answerer } from "./desk.ts";
import { coreMessageId } from "./queued-delivery.ts";
import { quotationOf } from "./replies.ts";
import type { AppSocket, Sockets } from "./sockets.ts";
import type { AppSurface } from "./surface.ts";
import type { Uploads } from "./uploads.ts";

/** What an owner's message in a room is taken with. */
export interface SayDeps {
	surface: Pick<AppSurface, "publish" | "deliver"> &
		Partial<Pick<AppSurface, "orderFresh" | "delivery">>;
	uploads: Pick<Uploads, "use" | "refOf">;
	sockets: Pick<Sockets, "deliver">;
}

/**
 * Keeps an owner's internal note in a room: stored and shown to the other readers, and given to
 * no one else. It does not reach the host, so the agent runs no turn, the note is not in its
 * conversation, and nothing about the room reads as asked.
 */
export async function keepNote(
	deps: SayDeps,
	connection: AppSocket,
	who: Answerer,
	room: ChannelKey,
	id: string,
	text: string,
	files: readonly RoomFile[],
	replyTo?: number,
): Promise<void> {
	const { surface, uploads, sockets } = deps;
	const message = await surface.publish(
		{
			room,
			kind: "owner",
			principalId: who.principalId,
			author: who.name,
			text,
			files: [...files],
			note: true,
			...(replyTo === undefined ? {} : { replyTo }),
		},
		connection,
	);
	uploads.use(files.map((file) => file.id));
	sockets.deliver({ type: "accepted", id, room, message }, { connection });
}

/**
 * Takes a message of the owner into a room: stores it, shows it to the other sockets, and
 * hands it to the host as the owner's. `files` are uploads the sender claimed, which move to
 * the stored files once the message is stored. `stored` hears the stored message, and is waited for, before the
 * host does, so a reply cannot overtake it. `replyTo` is the room's message this one replies to,
 * which the turn is given as a quotation; one the room does not hold is said to be gone.
 */
export async function say(
	deps: Pick<SayDeps, "surface" | "uploads">,
	room: ChannelKey,
	who: Answerer,
	text: string,
	files: readonly RoomFile[],
	{
		except,
		stored,
		check,
		generated,
		replyTo,
	}: {
		except?: AppSocket;
		stored?: (message: RoomMessage) => void | Promise<void>;
		check?: () => Promise<void>;
		generated?: boolean;
		replyTo?: number | undefined;
	},
): Promise<void> {
	const { surface, uploads } = deps;
	if (!who.actor)
		throw new PluginError(
			"a message needs the actor its sender's credential vouched for",
		);
	const actor = who.actor;
	const send = async () => {
		if (check && !except?.relinked) await check();
		if (except?.relinked) return;
		const reference =
			replyTo === undefined
				? undefined
				: quotationOf(await surface.delivery?.stored(room, replyTo));
		if (except?.relinked) return;
		const message = await surface.publish(
			{
				room,
				kind: "owner",
				principalId: who.principalId,
				author: who.name,
				text,
				files: [...files],
				...(replyTo === undefined ? {} : { replyTo }),
			},
			except,
		);
		uploads.use(files.map((file) => file.id));
		await stored?.(message);
		// The message and its files already exist. Do not start a new turn.
		if (except?.relinked) return;
		const inbound: InboundMessage = {
			channel: room,
			...(generated && { generated: true as const }),
			messageId: coreMessageId(message.id),
			actor,
			authorId: who.principalId,
			authorName: who.name,
			authorIsBot: false,
			isDirect: false,
			mentionsBot: false,
			repliesToBot: false,
			text,
			attachments: files.map((file) => uploads.refOf(file)),
			...(reference && { reference }),
		};
		surface.deliver(inbound);
	};
	return surface.orderFresh ? surface.orderFresh(room, send) : send();
}
