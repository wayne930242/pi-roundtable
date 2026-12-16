import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from "node:crypto";
import type { Authenticated } from "../auth/authenticator.ts";
import { notFound } from "./api-http.ts";
import type { SegmentRoom } from "./segment-log.ts";

export interface SearchPosition {
	before: number;
	high: number;
	pending: string;
	updating: string;
	cutoff: string;
	scope: string;
	expires: number;
}

/** Bind the reader and exact query without putting either in the URL token. */
export function searchContext(
	{ visitor, actor, session }: Authenticated,
	query: string,
) {
	return Buffer.from(
		JSON.stringify([
			visitor.principal.id,
			actor?.provider,
			actor?.subject,
			session,
			query,
		]),
	);
}

/** A new helper or dispatch thread must neither enter nor invalidate an existing walk.
 * Compare the database's exact UTC timestamps, not the rounded thread log stamp.
 * Any change to a pre-existing room's grant, generation or search inputs still invalidates it. */
export function searchScope(
	rooms: ReadonlyMap<string, SegmentRoom>,
	position?: Pick<SearchPosition, "scope" | "cutoff">,
) {
	const sources = [...rooms.values()].filter(
		(one) => !position || (one.opened ?? one.born) <= position.cutoff,
	);
	const inputs = sources.map((one) =>
		JSON.stringify([
			one.room,
			one.generation,
			one.born,
			one.name,
			one.displayName,
			one.helper,
			one.kind,
			one.origin,
		]),
	);
	const scope = createHash("sha256")
		.update(JSON.stringify(inputs.sort()))
		.digest("base64url");
	if (position && position.scope !== scope) throw notFound();
	return { sources, scope };
}

/** One key per reader endpoint and host lifetime. No stored results, open transactions or
 * persistent key. Encrypt the in-flight transaction ids too: they are not room data. */
export class SearchCursors<
	Position extends { expires: number } = SearchPosition,
> {
	readonly #key = randomBytes(32);

	issue(context: Buffer, position: Position) {
		const nonce = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
		cipher.setAAD(context);
		const payload = JSON.stringify(position);
		const padded = payload.padEnd(Math.ceil(payload.length / 512) * 512);
		return Buffer.concat([
			nonce,
			cipher.update(padded),
			cipher.final(),
			cipher.getAuthTag(),
		]).toString("base64url");
	}

	read(context: Buffer, token: string): Position {
		const data = Buffer.from(token, "base64url");
		if (data.length < 28 || data.toString("base64url") !== token)
			throw notFound();
		try {
			const decipher = createDecipheriv(
				"aes-256-gcm",
				this.#key,
				data.subarray(0, 12),
			);
			decipher.setAAD(context);
			decipher.setAuthTag(data.subarray(-16));
			const payload = Buffer.concat([
				decipher.update(data.subarray(12, -16)),
				decipher.final(),
			]);
			// Only issue() on this very instance can have written an authenticated payload.
			const position: Position = JSON.parse(payload.toString());
			if (position.expires > Date.now()) return position;
		} catch {
			// Do not distinguish a change in access, a malformed token, or a restart.
		}
		throw notFound();
	}
}
