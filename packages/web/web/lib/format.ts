import type { ChannelName, ConversationView } from "../../src/api-types.ts";
import { locale, translate as t } from "./messages.ts";

/** `just now`, `12 min ago`, `3 h ago`, `2 d ago`, or the date for anything older than a week. */
export function ago(
	iso: string | undefined,
	now: number,
	timeZone: string,
): string {
	if (!iso) return "—";
	const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
	if (minutes < 1) return t("just now");
	if (minutes < 60) return t("{count} min ago", { count: minutes });
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return t("{count} h ago", { count: hours });
	const days = Math.floor(hours / 24);
	return days <= 7 ? t("{count} d ago", { count: days }) : when(iso, timeZone);
}

/** A date and time in the host's zone. */
export function when(iso: string, timeZone: string): string {
	return new Intl.DateTimeFormat(locale(), {
		timeZone,
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(new Date(iso));
}

export function size(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function kilo(tokens: number): string {
	return `${Math.round(tokens / 1000)}k`;
}

/** The channel's name as the lists show it, with its server. */
export function channelTitle(
	channel: ChannelName | undefined,
	id: string,
): { title: string; detail?: string } {
	switch (channel?.kind) {
		case "dm":
			return {
				title: channel.name
					? t("Direct message · {name}", { name: channel.name })
					: t("Direct message"),
			};
		case "guild":
			return { title: `#${channel.name}`, detail: channel.guild };
		case "gone":
			return { title: id, detail: t("channel no longer exists") };
		case "unknown":
			return { title: id, detail: t("channel name unavailable") };
		default:
			return { title: id };
	}
}

/** A link that opens the channel in Discord; direct messages open under `@me`. */
export function discordUrl(
	channelId: string,
	guildId: string | undefined,
): string {
	return `https://discord.com/channels/${guildId ?? "@me"}/${channelId}`;
}

/** Today in the host's zone as `YYYY-MM-DD`, which decides whether an event has passed. */
export function today(timeZone: string): string {
	return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
}

/** What a conversation is called in lists and headings. */
export function conversationTitle(conversation: ConversationView): string {
	if (conversation.kind === "outside")
		return (
			conversation.firstMessage ||
			t("Session {id}", { id: conversation.id.slice(0, 8) })
		);
	if (conversation.kind === "plugin")
		return (
			conversation.title ||
			conversation.firstMessage ||
			t("Conversation {key}", { key: conversation.key })
		);
	const { title } = channelTitle(conversation.channel, conversation.id);
	return conversation.member ? `${title} · ${conversation.member}` : title;
}

/** The time of day in the host's zone, such as `14:05`. */
export function clock(iso: string, timeZone: string): string {
	return new Intl.DateTimeFormat(locale(), {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(new Date(iso));
}

/** The day in the host's zone, such as `28 Oct`, or `Today` and `Yesterday`. */
export function dayLabel(iso: string, now: number, timeZone: string): string {
	const key = (ms: number) =>
		new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(ms));
	const day = key(Date.parse(iso));
	if (day === key(now)) return t("Today");
	if (day === key(now - 86_400_000)) return t("Yesterday");
	return new Intl.DateTimeFormat(locale(), {
		timeZone,
		day: "numeric",
		month: "short",
	}).format(new Date(iso));
}

/** When a row of a list last moved: the time of day for today, else the day. */
export const stamp = (iso: string, timeZone: string): string =>
	dayKey(iso, timeZone) === today(timeZone)
		? clock(iso, timeZone)
		: dayLabel(iso, Date.now(), timeZone);

/** The calendar day of a time in the host's zone, to tell whether two messages share one. */
export function dayKey(iso: string, timeZone: string): string {
	return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(iso));
}
