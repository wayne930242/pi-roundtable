/** How wide words are drawn, in the width of one Chinese character. A picture cannot ask the font. */

const WIDE =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u2014\u2026\u3000-\u303f\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;
const NARROW = /[iljtfrI.,:;'|!()[\]{}\s]/;

const widthOfOne = (letter: string) =>
	WIDE.test(letter)
		? 1
		: NARROW.test(letter)
			? 0.34
			: /[A-Z@%&mwMW]/.test(letter)
				? 0.78
				: 0.56;

export const widthOf = (text: string): number =>
	[...text].reduce((sum, letter) => sum + widthOfOne(letter), 0);

/** A little over is let through: the estimate is on the wide side. */
export const fits = (text: string, width: number): boolean =>
	widthOf(text) <= width + 0.5;

/** The words, cut with a mark where they would be wider than there is room. */
export function cut(text: string, width: number): string {
	if (widthOf(text) <= width) return text;
	let kept = "";
	let used = 1;
	for (const letter of text) {
		used += widthOfOne(letter);
		if (used > width) break;
		kept += letter;
	}
	return `${kept.trimEnd()}…`;
}
