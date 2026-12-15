import { MessageFlags } from "discord.js";
import type { DiscordCard, DiscordPoster, PostedMessage } from "./poster.ts";
import { isHttps, LINK_BUTTON_URL_MAX } from "./poster-card-parts.ts";
import { cardBody, checkSnowflake } from "./poster-checks.ts";
import { DiscordPosterError, invalid } from "./poster-errors.ts";

/** Create only. Webhooks, forum starters and edits still use cardBody directly. */
export function botCardBody(
	card: DiscordCard,
	options: Parameters<DiscordPoster["sayCard"]>[2],
) {
	const body = cardBody(card);
	if (options === undefined) return body;
	if (typeof options !== "object" || options === null || Array.isArray(options))
		throw invalid("a card's delivery options must be an object");
	const { silent, nonce } = options;
	if (silent !== undefined && typeof silent !== "boolean")
		throw invalid("a card's silent option must be a boolean");
	if (
		nonce !== undefined &&
		(typeof nonce !== "string" || !/^[A-Za-z0-9_-]{1,25}$/.test(nonce))
	)
		throw invalid(
			"a card nonce needs 1 to 25 ASCII letters, digits, underscores or hyphens",
		);
	return {
		...body,
		...(silent
			? {
					flags:
						("flags" in body ? body.flags : 0) |
						MessageFlags.SuppressNotifications,
				}
			: {}),
		...(nonce === undefined ? {} : { nonce, enforce_nonce: true }),
	};
}

export const DIRECT_CARD_WINDOW = 100;

export function checkDirectCardLookup(
	channelId: string,
	linkUrl: string,
): void {
	checkSnowflake("a channel", channelId);
	if (
		typeof linkUrl !== "string" ||
		!linkUrl.startsWith("https://") ||
		!isHttps(linkUrl) ||
		/\s/.test(linkUrl) ||
		[...linkUrl].length > LINK_BUTTON_URL_MAX
	)
		throw invalid("a card lookup needs an absolute https link button address");
}

/** Do not choose between cards that share a link or return the contents of any message. */
export function uniqueCard(
	channelId: string,
	ids: string[],
): PostedMessage | undefined {
	if (ids.length > 1)
		throw new DiscordPosterError(
			"rejected",
			"more than one direct card has that link",
		);
	const messageId = ids[0];
	return messageId === undefined ? undefined : { channelId, messageId };
}
