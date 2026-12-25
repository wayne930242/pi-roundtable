import { dot, line, rect, text } from "./svg.ts";
import { cut, widthOf } from "./widths.ts";

/**
 * What a custom part will roughly look like, as the Builder gives it: a few shapes, placed in
 * hundredths of the box from its upper left corner. It is data, and is drawn dashed.
 */
export type Shape =
	| { rect: [x: number, y: number, w: number, h: number] }
	| { line: [x1: number, y1: number, x2: number, y2: number] }
	| { circle: [x: number, y: number, r: number] }
	| { text: [x: number, y: number]; say: string };

/** So many shapes an outline may have, and so many characters a word on it. */
export const OUTLINE = { shapes: 40, say: 40 } as const;

const SIZES = { rect: 4, line: 4, circle: 3, text: 2 } as const;

function isShape(value: unknown): value is Shape {
	if (value === null || typeof value !== "object") return false;
	const { say, ...rest } = value as Record<string, unknown>;
	const [[name = "", at] = [], ...others] = Object.entries(rest);
	const size = Object.hasOwn(SIZES, name)
		? SIZES[name as keyof typeof SIZES]
		: 0;
	return (
		others.length === 0 &&
		Array.isArray(at) &&
		at.length === size &&
		at.every((n) => typeof n === "number" && n >= 0 && n <= 100) &&
		(name === "text"
			? typeof say === "string" && !!say.trim() && say.length <= OUTLINE.say
			: say === undefined)
	);
}
export const isOutline = (value: unknown): value is Shape[] =>
	Array.isArray(value) &&
	value.length > 0 &&
	value.length <= OUTLINE.shapes &&
	value.every(isShape);

/** The shapes in the box that starts at this place. */
export function outlined(
	shapes: readonly Shape[],
	left: number,
	top: number,
	w: number,
	h: number,
): string {
	const x = (n: number) => left + (n / 100) * w;
	const y = (n: number) => top + (n / 100) * h;
	const labels: string[] = [];
	const marks = shapes
		.map((shape) => {
			if ("rect" in shape) {
				const [at, down, wide, high] = shape.rect;
				return rect(
					x(at),
					y(down),
					(Math.min(wide, 100 - at) / 100) * w,
					(Math.min(high, 100 - down) / 100) * h,
					"rough",
				);
			}
			if ("line" in shape) {
				const [x1, y1, x2, y2] = shape.line;
				return line(x(x1), y(y1), x(x2), y(y2), "rough");
			}
			if ("circle" in shape) {
				const [at, down, r] = shape.circle;
				// Within the box, whatever was asked for.
				const most = Math.min(at, 100 - at) * (w / 100);
				const high = Math.min(down, 100 - down) * (h / 100);
				return dot(
					x(at),
					y(down),
					Math.min((r / 100) * w, most, high),
					"rough",
				);
			}
			const [at, down] = shape.text;
			// Paint labels last on the same ground as the box, even when the model
			// puts a stroke through a digit or supplies the legend before the lines.
			const words = cut(shape.say, Math.max(1, (w - 4) / 10));
			const width = widthOf(words) * 10 + 4;
			const start = Math.max(left, Math.min(x(at) - 2, left + w - width));
			const baseline = Math.max(top + 10, Math.min(y(down), top + h - 3));
			labels.push(
				rect(start, baseline - 10, width, 13, "box", 1) +
					text(start + 2, baseline, words, "key"),
			);
			return "";
		})
		.join("");
	return marks + labels.join("");
}
