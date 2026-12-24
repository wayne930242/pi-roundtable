import type { Id } from "../../src/space/types.ts";
import type { OpenSpace } from "./open-space.ts";

/** What a page asks of the server beyond reading and records. The press names its element, never the content. */
export type ServerPress =
	| { kind: "refresh" | "task"; el: Id }
	| { kind: "ask"; text: string }
	| { kind: "schedule"; el: Id; act: "pause" | "resume" | "run" };

/** Which of them the server takes. None yet, so their controls are off and none can seem to have worked. */
export const canPress = (_kind: ServerPress["kind"]): boolean => false;

/** Where every such press ends. */
export async function press(_space: OpenSpace, what: ServerPress) {
	if (!canPress(what.kind)) throw new Error(`"${what.kind}" is off`);
}
