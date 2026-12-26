import type {
	BuilderRefusal,
	BuilderRefusalCode,
} from "../../../src/api-types.ts";
import { ApiFailure } from "../../lib/api.ts";
import type { PocketServer } from "../../lib/pocket-server.ts";

/** A refusal that tells for sure that nothing was done. */
export type RefusedCode = Exclude<BuilderRefusalCode, "unavailable">;
const REFUSED: ReadonlySet<string> = new Set<RefusedCode>([
	"bad_request",
	"too_long",
	"busy",
	"too_often",
	"too_many",
	"archived",
	"changed",
	"shut",
	"reused",
]);

export type Answer<T> =
	| { is: "done"; answer: T }
	| { is: "refused"; code: RefusedCode }
	/** No answer came, or none that tells whether it was done. */
	| { is: "lost"; signedOut: boolean; missing?: boolean };

/** Asks the Builder for one thing. Sent again with the same body, it is still done once. */
export async function askOnce<T>(
	server: PocketServer,
	path: string,
	body: { requestId: string } | { draft: string; last: string },
): Promise<Answer<T>> {
	try {
		return {
			is: "done",
			answer: await server.ask<T>(path, { method: "POST", body }),
		};
	} catch (failure) {
		if (!(failure instanceof ApiFailure))
			return { is: "lost", signedOut: false };
		const { code = "" } = (failure.body ?? {}) as Partial<BuilderRefusal>;
		if (REFUSED.has(code)) return { is: "refused", code: code as RefusedCode };
		return {
			is: "lost",
			signedOut: failure.status === 401 || failure.status === 403,
			missing: failure.status === 404,
		};
	}
}
