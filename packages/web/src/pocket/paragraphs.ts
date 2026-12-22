/** Above this many compared pairs a rewritten stretch counts as edited throughout. */
const MAX_PAIRS = 4_000_000;

export const paragraphs = (body: string) => body.split("\n");

/**
 * Where each paragraph of `from` stands in `to`; one that was edited or removed is absent. The
 * longest run of paragraphs both texts share, in order, keeps its places, so of several identical
 * paragraphs each one stays itself.
 */
export function follow(from: string, to: string): Map<number, number> {
	const a = paragraphs(from);
	const b = paragraphs(to);
	const moved = new Map<number, number>();
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start])
		moved.set(start, start++);
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1])
		moved.set(--endA, --endB);
	const rows = endA - start;
	const width = endB - start + 1;
	if (!rows || width === 1 || rows * width > MAX_PAIRS) return moved;
	// shared[i][j]: how many paragraphs the rests of both stretches share, in order.
	const shared = new Uint32Array((rows + 1) * width);
	const at = (i: number, j: number) => shared[i * width + j] ?? 0;
	for (let i = rows - 1; i >= 0; i--)
		for (let j = width - 2; j >= 0; j--)
			shared[i * width + j] =
				a[start + i] === b[start + j]
					? at(i + 1, j + 1) + 1
					: Math.max(at(i + 1, j), at(i, j + 1));
	for (let i = 0, j = 0; i < rows && j < width - 1; )
		if (a[start + i] === b[start + j]) moved.set(start + i++, start + j++);
		else if (at(i + 1, j) >= at(i, j + 1)) i++;
		else j++;
	return moved;
}

/** `body` with one paragraph replaced; undefined when that paragraph no longer reads `before`. */
export function replaced(
	body: string,
	{ at, before, after }: { at: number; before: string; after: string },
) {
	const lines = paragraphs(body);
	if (lines[at] !== before) return undefined;
	lines[at] = after;
	return lines.join("\n");
}
