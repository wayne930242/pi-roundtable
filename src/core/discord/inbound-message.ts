import {
	type Channel,
	ChannelType,
	type Message,
	MessageReferenceType,
} from "discord.js";
import type { InboundMessage } from "../contract/channels.ts";
import { channelKey } from "../contract/surface.ts";
import type { AttachmentRef } from "../domain/attachment.ts";
import { withEmbeds } from "./embed-text.ts";
import type { LateTurn } from "./owner-cards.ts";

/** Who the bot is on Discord, as far as the client knows it. */
export interface BotIdentity {
	/** The bot user's id; undefined until the client is ready. */
	botId: string | undefined;
	/** The application's id, which the webhooks the assistant created carry. */
	applicationId: string | undefined;
}

/** The files of `message`, carried by the message `carrier` (a forward's by the forwarding message). */
function attachmentRefs(
	message: Pick<Message, "attachments">,
	carrier: string,
): AttachmentRef[] {
	return [...message.attachments.values()].map((attachment) => ({
		url: attachment.url,
		name: attachment.name,
		...(attachment.contentType ? { contentType: attachment.contentType } : {}),
		size: attachment.size,
		id: attachment.id,
		messageId: carrier,
		...(attachment.title ? { title: attachment.title } : {}),
		...(attachment.description ? { description: attachment.description } : {}),
	}));
}

function referenceOf(referenced: Message, mention: RegExp) {
	return {
		text: withEmbeds(referenced.content, referenced.embeds)
			.replace(mention, "")
			.trim(),
		attachments: attachmentRefs(referenced, referenced.id),
		// The fetched message's own channel: a forum post's starter is in the post itself; a referenced message elsewhere, such as a crosspost's source, is in another channel.
		channel: channelKey("discord", referenced.channelId),
		authorId: referenced.author.id,
		...(referenced.webhookId
			? { webhookName: referenced.author.username }
			: {}),
	};
}

function threadFacts(
	parentId: string,
	parent: Pick<Channel, "type"> | null | undefined,
): NonNullable<InboundMessage["thread"]> {
	return {
		parentId,
		parentKind:
			parent?.type === ChannelType.GuildText
				? "text"
				: parent?.type === ChannelType.GuildForum
					? "forum"
					: "other",
	};
}

/** What a thread's parent is: a text channel, a forum, or something else (also a parent that cannot be read). */
export async function threadOf(
	channel: Channel | null | undefined,
): Promise<InboundMessage["thread"] | undefined> {
	if (!channel?.isThread() || !channel.parentId) return undefined;
	const parent =
		channel.parent ??
		(await channel.guild.channels.fetch(channel.parentId).catch(() => null));
	return threadFacts(channel.parentId, parent);
}

/**
 * `threadOf` from the client's cache alone, never fetching: for an interaction, which must answer
 * Discord within three seconds. A parent that is not cached reads as "other".
 */
export function cachedThreadOf(
	channel: Channel | null | undefined,
): InboundMessage["thread"] | undefined {
	if (!channel?.isThread() || !channel.parentId) return undefined;
	return threadFacts(channel.parentId, channel.parent);
}

/**
 * The facts of one Discord message, as the neutral `InboundMessage`; undefined for the bot's own
 * messages and before the client is ready. A forward reports the channel it came from as a
 * channel key, and a webhook's post as an integration.
 */
export async function toInbound(
	message: Message,
	{ botId, applicationId }: BotIdentity,
): Promise<InboundMessage | undefined> {
	if (!botId || message.author.id === botId) return undefined;
	// botId is the bot's own Discord user id from the client, a snowflake, not message text.
	// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
	const mention = new RegExp(`<@!?${botId}>`, "g");
	const reference = message.reference;
	// A forward also has a reference, to a message elsewhere; its copy is the snapshot.
	const forward =
		reference?.type === MessageReferenceType.Forward
			? message.messageSnapshots.first()
			: undefined;
	const referenced =
		reference?.messageId && !forward
			? await message.fetchReference().catch(() => undefined)
			: undefined;
	const authorName =
		message.member?.displayName ??
		message.author.globalName ??
		message.author.username;
	const roleIds = message.member
		? [...message.member.roles.cache.keys()]
		: undefined;
	const thread = await threadOf(message.channel);
	return {
		channel: channelKey("discord", message.channelId),
		messageId: message.id,
		// A DM has no member, so its author's roles are unknown, not none.
		actor: {
			provider: "discord",
			subject: message.author.id,
			name: authorName,
			surface: "discord",
			...(roleIds
				? { roles: roleIds.map((role) => `discord:role:${role}`) }
				: {}),
			...(message.guildId ? { space: message.guildId } : {}),
			legacyId: message.author.id,
		},
		authorId: message.author.id,
		authorName,
		authorIsBot: message.author.bot,
		...(roleIds ? { authorRoleIds: roleIds } : {}),
		...(message.webhookId
			? {
					integration: {
						id: message.webhookId,
						// Webhooks the assistant created carry its application on every message they post.
						own:
							message.applicationId !== null &&
							message.applicationId === (applicationId ?? botId),
					},
				}
			: {}),
		isDirect: message.channel.isDMBased(),
		...(thread ? { thread } : {}),
		...(message.guildId ? { space: message.guildId } : {}),
		mentionsBot: message.mentions.users.has(botId),
		mentionedUserIds: [...message.mentions.users.keys()],
		repliesToBot: referenced?.author.id === botId,
		text: withEmbeds(message.content, message.embeds)
			.replace(mention, "")
			.trim(),
		attachments: [
			...attachmentRefs(message, message.id),
			...(forward ? attachmentRefs(forward, message.id) : []),
		],
		...(forward && reference?.channelId
			? {
					forwarded: {
						text: forward.content ?? "",
						source: channelKey("discord", reference.channelId),
						url: `https://discord.com/channels/${reference.guildId ?? "@me"}/${reference.channelId}/${reference.messageId ?? ""}`,
					},
				}
			: {}),
		...(referenced ? { reference: referenceOf(referenced, mention) } : {}),
	};
}

/**
 * A card's late answer as a message from whoever answered, in the card's channel, standing in
 * for the card's message: the router resolves its author as any other's, and the claim answers it.
 */
export function lateAnswerMessage(turn: LateTurn): InboundMessage {
	const { user } = turn;
	const roles = user.roleIds;
	return {
		channel: channelKey("discord", turn.channelId),
		messageId: turn.messageId,
		...(!turn.ownQuestion && { generated: true as const }),
		actor: {
			provider: "discord",
			subject: user.id,
			name: user.name,
			surface: "discord",
			...(roles ? { roles: roles.map((role) => `discord:role:${role}`) } : {}),
			...(turn.guildId ? { space: turn.guildId } : {}),
			legacyId: user.id,
		},
		authorId: user.id,
		authorName: user.name,
		authorIsBot: false,
		...(roles ? { authorRoleIds: roles } : {}),
		...(turn.guildId ? { space: turn.guildId } : {}),
		isDirect: turn.isDirect,
		// The card's thread, as the live message there carries it, so a consumer routes it the same.
		...(turn.thread ? { thread: turn.thread } : {}),
		// Pressing the assistant's card speaks to it, as a mention does.
		mentionsBot: true,
		repliesToBot: true,
		text: turn.text,
		attachments: [],
	};
}
