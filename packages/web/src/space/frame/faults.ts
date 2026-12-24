/** Something in a custom part's code that keeps it from being served. */
export interface CodeFault {
	code:
		| "syntax"
		| "module"
		| "closing_text"
		| "refused_tag"
		| "handler"
		| "address"
		| "bad_text"
		| "too_large";
	where: "html" | "css" | "js";
	/** One English sentence, for the Builder. */
	say: string;
	/** The line of the script as it was written, from 1. */
	line?: number;
}

export class FrameCodeError extends Error {
	override readonly name = "FrameCodeError";
	constructor(readonly faults: readonly CodeFault[]) {
		super(faults.map(({ where, say }) => `${where}: ${say}`).join("\n"));
	}
}
