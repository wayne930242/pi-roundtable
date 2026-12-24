import type { CodeFault } from "./faults.ts";

export type Rebuilt =
	| {
			ok: true;
			js: string;
			/** What the counter is called: a name the code uses nowhere, so it cannot shadow it. */
			tick: string;
	  }
	| { ok: false; fault: CodeFault };

/** Rebuilds the script of a custom part; it cannot yet. */
export const rebuildScript = (_source: string): Rebuilt => ({
	ok: false,
	fault: { code: "syntax", where: "js", say: "No script is read yet." },
});
