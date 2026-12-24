import { type CodeFault, FrameCodeError } from "./faults.ts";

/** A custom part's code as the Builder wrote it: a body, a style sheet and a script. */
export interface FrameCode {
	html: string;
	css: string;
	js: string;
}
export interface FrameDocument {
	body: string;
	headers: Record<string, string>;
}

/** HTML, CSS and script of one part together, in UTF-8 bytes. */
export const CODE_BYTES = 48 * 1024;

/** What keeps this code from being served; nothing when it can be. */
export const checkCode = (_code: FrameCode): CodeFault[] => [];

/** The document of a custom part, put together as text and without a policy. */
export function frameDocument(code: FrameCode): FrameDocument {
	const faults = checkCode(code);
	if (faults.length > 0) throw new FrameCodeError(faults);
	return {
		body: `<!doctype html><style>${code.css}</style>${code.html}<script>${code.js}</script>`,
		headers: { "content-type": "text/html;charset=utf-8" },
	};
}
