import type { SQL } from "bun";
import type { InboundMessage, Migration } from "pi-roundtable";
import {
	REPLY_CARD_CHARS,
	type RoomFile,
	type RoomMessage,
	type RoomReply,
} from "../api-types.ts";
import { storedJson } from "../host/stored-json.ts";

/** The most characters of the replied-to message the knight's turn quotes; a longer one says how much was left out. */
export const QUOTE_CHARS = 4000;

interface Row {
	id: string | number | bigint;
	reply_to: string | number | bigint;
	author_name: string | null;
	text: string | null;
	files: RoomFile[] | string | null;
}

/** The start of a text, never half of a surrogate pair. */
function cut(text: string, max: number): string {
	const last = text.charCodeAt(max - 1);
	const split = text.length > max && last >= 0xd800 && last <= 0xdbff;
	return text.slice(0, split ? max - 1 : max);
}

/** Whether the message is one a person can reply to: something said, neither a line of the server's, a note of the readers' own, nor a card between agents. The query of `ReplyCards` asks the same. */
const repliable = (message: RoomMessage): boolean =>
	message.kind !== "system" && !message.note && !message.intercom;

/**
 * What the messages of the app's rooms reply to. A message keeps only the number of the one it
 * replies to (`reply_to`): who wrote it and what it says is read from the room itself each time, so
 * a card never shows more than the room still holds, and a number of another room names nothing.
 */
export class ReplyCards {
	readonly #sql: SQL;

	constructor(sql: SQL) {
		this.#sql = sql;
	}

	/** The column with the message replied to; no foreign key, as a reply outlives it. */
	static readonly migration: Migration = {
		name: "web-room-messages-reply-to",
		up: async (sql) => {
			await sql`ALTER TABLE web_room_messages ADD COLUMN IF NOT EXISTS reply_to bigint`;
		},
	};

	/** The messages of one room, each reply with the card of the message it replies to. */
	async on(messages: RoomMessage[]): Promise<RoomMessage[]> {
		const owners = messages.filter((one) => one.kind === "owner");
		const [first] = owners;
		if (!first) return messages;
		const rows: Row[] = await this.#sql`
			SELECT m.id, m.reply_to, o.author_name, left(o.text, ${REPLY_CARD_CHARS + 1}) AS text, o.files
			FROM web_room_messages m
			LEFT JOIN web_room_messages o ON o.id = m.reply_to AND o.room = m.room AND o.id < m.id
				AND o.kind <> 'system' AND NOT o.note AND o.intercom IS NULL
			WHERE m.room = ${first.room} AND m.reply_to IS NOT NULL
				AND m.id IN ${this.#sql(owners.map((one) => one.id))}`;
		if (rows.length === 0) return messages;
		const cards = new Map(rows.map((row) => [Number(row.id), cardOf(row)]));
		return messages.map((one) => {
			const replyTo = cards.get(one.id);
			return replyTo ? { ...one, replyTo } : one;
		});
	}

	/** The same for one message, or for none. */
	async onOne<T extends RoomMessage | undefined>(message: T): Promise<T> {
		if (!message) return message;
		const [one] = await this.on([message]);
		return one as T;
	}
}

function cardOf(row: Row): RoomReply {
	const id = Number(row.reply_to);
	if (row.author_name === null) return { id, gone: true };
	const [file] = storedJson(row.files ?? [], "message files");
	return {
		id,
		author: row.author_name,
		text: cut(row.text ?? "", REPLY_CARD_CHARS),
		...(file ? { file: file.name } : {}),
	};
}

/**
 * The replied-to message as the host's turn takes it: quoted under its author's name, at most
 * `QUOTE_CHARS` of it, with the names of its files, which the conversation was given when it came.
 * One the room does not hold, or that nobody can reply to, is said to be gone.
 */
export function quotationOf(
	message: RoomMessage | undefined,
): NonNullable<InboundMessage["reference"]> {
	if (!message || !repliable(message))
		return {
			text: "(That message is no longer available.)",
			attachments: [],
		};
	const { kind, author, files } = message;
	const text = cut(message.text, QUOTE_CHARS);
	const lines = [
		text,
		...(text.length < message.text.length
			? [
					`[Cut here: these are the first ${text.length} of its ${message.text.length} characters.]`,
				]
			: []),
		...(files.length
			? [`[Files: ${files.map((file) => file.name).join(", ")}]`]
			: []),
	];
	return {
		text: lines.join("\n"),
		attachments: [],
		from: {
			name: author,
			kind:
				kind === "owner" ? "person" : kind === "agent" ? "agent" : "external",
		},
		// In a group the member replied to answers, as on a surface that posts it through a webhook.
		...(kind === "agent" ? { webhookName: author } : {}),
	};
}
