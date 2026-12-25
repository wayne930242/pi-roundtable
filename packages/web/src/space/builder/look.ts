/** What of a drawing changes before the eye, found in its markup. */

/** Less than this is not seen as a move, in the units of the drawing. */
const SEEN = 8;

/** The markup without its pale parts: what stands there in ink. */
export function inkOf(svg: string): string {
	let ink = "";
	/** For each open group, whether it is pale. */
	const open: boolean[] = [];
	for (const piece of svg.split(/(<g(?: [^>]*)?>|<\/g>)/)) {
		if (piece.startsWith("<g")) open.push(piece.includes('"old"'));
		else if (piece === "</g>") open.pop();
		else if (!open.includes(true)) ink += piece;
	}
	return ink;
}

/** Whether two drawings look alike: the same marks and words, none of them moved so far that he sees it. */
export function alike(one: string, other: string): boolean {
	if (one === other) return true;
	const [a, b] = [placesIn(one), placesIn(other)];
	return (
		a.marks === b.marks &&
		a.at.every((value, n) => Math.abs(value - (b.at[n] ?? 0)) < SEEN)
	);
}
/** The numbers in the marks, and all else with a hole for each of them. */
function placesIn(svg: string): { marks: string; at: number[] } {
	const at: number[] = [];
	const marks = svg.replace(/<[^>]*>/g, (mark) =>
		mark.replace(/-?\d+(?:\.\d+)?/g, (value) => {
			at.push(Number(value));
			return "#";
		}),
	);
	return { marks, at };
}
