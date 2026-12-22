/**
 * The page's background in each look and scheme, which the browser's toolbar takes (`--bg` in
 * tokens.css and in each look's own file under styles/). Pure data: the server writes it into the page, and the
 * page itself reads it when the look or the scheme changes.
 */
export const PAGE_COLORS = {
	modern: { light: "#f5f6f8", dark: "#0f1115" },
	camelot: { light: "#f4ead5", dark: "#0f1726" },
	vellum: { light: "#f3f4f7", dark: "#121829" },
} as const;

/** How the page looks: the plain one, the fantasy one, or the quiet one of the task workspace. */
export type PageLook = keyof typeof PAGE_COLORS;

export const PAGE_LOOKS = Object.keys(PAGE_COLORS) as PageLook[];
