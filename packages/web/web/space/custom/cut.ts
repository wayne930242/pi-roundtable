/** A text of at most so many characters, with a mark where the rest is cut off, and how many those are. */
export function cutTo(
	text: string,
	most: number,
): { text: string; left: number } {
	const signs = [...text];
	const left = Math.max(0, signs.length - most);
	return {
		text: left ? `${signs.slice(0, most).join("")}…` : text,
		left,
	};
}
