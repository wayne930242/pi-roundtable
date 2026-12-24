/** The few marks a drawing is made of. Every text in it goes through `text`, every place through `at`. */

/** What XML does not take at all, not even escaped: one of these would spoil the whole picture. */
const NO_XML = /[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
const ESCAPED: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};
const escaped = (words: string): string =>
	words
		.toWellFormed()
		.replace(NO_XML, "")
		.replace(/[&<>"']/g, (letter) => ESCAPED[letter] ?? "");

const at = (value: number): string =>
	Number.isFinite(value) ? `${Math.round(value * 10) / 10}` : "0";

export type Look = string;

export const text = (
	x: number,
	y: number,
	words: string,
	look: Look = "",
	anchor: "start" | "middle" | "end" = "start",
): string =>
	`<text x="${at(x)}" y="${at(y)}"${look && ` class="${look}"`}${anchor === "start" ? "" : ` text-anchor="${anchor}"`}>${escaped(words)}</text>`;

export const rect = (
	x: number,
	y: number,
	w: number,
	h: number,
	look: Look,
	round = 3,
): string =>
	`<rect x="${at(x)}" y="${at(y)}" width="${at(Math.max(w, 0))}" height="${at(Math.max(h, 0))}" rx="${round}" class="${look}"/>`;

export const line = (
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	look: Look,
): string =>
	`<path d="M${at(x1)} ${at(y1)}L${at(x2)} ${at(y2)}" class="${look}"/>`;

export const dot = (x: number, y: number, r: number, look: Look): string =>
	`<circle cx="${at(x)}" cy="${at(y)}" r="${at(r)}" class="${look}"/>`;

export const path = (
	points: readonly (readonly [number, number])[],
	look: Look,
): string =>
	`<polyline points="${points.map(([x, y]) => `${at(x)},${at(y)}`).join(" ")}" class="${look}"/>`;
