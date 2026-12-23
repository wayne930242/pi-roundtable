/**
 * `text` made safe to put inside a line of Discord markdown: nothing in it formats, links or
 * mentions anyone, and a line break becomes a space. An `@` stays, so an address reads as written,
 * and so does a bare web address, which a surface may link; see `plainLine`.
 */
export function inlineText(text: string): string {
	return text
		.replace(/\s*\n\s*/g, " ")
		.replace(/[\\*_~`|[\]<>]/g, "\\$&")
		.replace(/@(?=everyone|here)/g, "@\u200b");
}

/** `text` as `inlineText` makes it, with no bare address a surface would link either. */
export function plainLine(text: string): string {
	return inlineText(text)
		.replaceAll("&", "\\&")
		.replaceAll("://", ":\u200b//")
		.replace(/\bwww(?=\.)/gi, "$&\u200b");
}

/** `text` within `max` characters as a person counts them, so an emoji is never split; a cut ends in `…`. */
export function shorten(text: string, max: number): string {
	const kept: number[] = [];
	const characters = new Intl.Segmenter(undefined, {
		granularity: "grapheme",
	}).segment(text);
	for (const { index } of characters) {
		kept.push(index);
		if (kept.length > max) return `${text.slice(0, kept[max - 1]).trimEnd()}…`;
	}
	return text;
}
