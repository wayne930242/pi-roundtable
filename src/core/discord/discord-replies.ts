import { AttachmentBuilder, type Client } from "discord.js";
import type { ChannelKey, OutboundReply } from "../domain/conversation.ts";
import type { InterimPosts } from "../domain/interim.ts";
import type { Logger } from "../kernel/log.ts";
import type { PrivateReplies } from "./managed-replies.ts";

export const DISCORD_PREFIX = "discord:";

export async function sendableChannel(client: Client, channel: ChannelKey) {
	if (!channel.startsWith(DISCORD_PREFIX))
		throw new Error(`not a Discord channel: ${channel}`);
	const target = await client.channels.fetch(
		channel.slice(DISCORD_PREFIX.length),
	);
	if (!target?.isSendable())
		throw new Error(`channel ${channel} cannot receive messages`);
	return target;
}

/** The channel's interim posts: ordinary messages, edited in place for the progress line. */
export function discordInterim(
	client: Client,
	channel: ChannelKey,
): InterimPosts | undefined {
	if (!channel.startsWith(DISCORD_PREFIX)) return undefined;
	return {
		post: async (text) => {
			const target = await sendableChannel(client, channel);
			const message = await target.send({
				content: text,
				allowedMentions: { parse: ["users"] },
			});
			return {
				edit: async (change) => {
					await message.edit({ content: change });
				},
			};
		},
	};
}

/**
 * Discord draws attachments below a message's text, so the card goes out as its own message
 * first and produced files last, each on its own. Replies may mention people but never everyone or a role. A card
 * Discord refuses (a channel without Attach Files) is logged, and the text still goes out. */
export async function sendDiscordReply(
	client: Client,
	channel: ChannelKey,
	reply: OutboundReply,
	logger: Logger,
	approvals?: PrivateReplies,
): Promise<void> {
	const attach = approvals?.take(channel, reply);
	const target = await sendableChannel(client, channel);
	const allowedMentions = { parse: ["users" as const] };
	if (reply.thinking) {
		await target.send({ content: reply.thinking, allowedMentions });
	}
	if (reply.card) {
		const card = new AttachmentBuilder(Buffer.from(reply.card), {
			name: "card.png",
		});
		await target.send({ files: [card] }).catch((err: unknown) => {
			logger.warn(
				{ channel, err },
				"reply card not posted; sending the text alone",
			);
		});
	}
	for (const [index, chunk] of reply.chunks.entries()) {
		const message = await target.send({ content: chunk, allowedMentions });
		if (attach && index === reply.chunks.length - 1) await attach(message);
	}
	// One file per message: Discord crops several images in one message into a grid.
	for (const file of reply.files ?? []) {
		await target.send({
			files: [
				new AttachmentBuilder(Buffer.from(file.data), { name: file.name }),
			],
		});
	}
}
