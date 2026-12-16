import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Authenticated } from "../auth/authenticator.ts";
import { notFound } from "./api-http.ts";
import type { SegmentRoom } from "./segment-log.ts";

export interface SearchPosition {
	before: number;
	high: number;
	pending: string;
	expires: number;
}

/** Bind, but never put in the URL, the reader, exact query and authorized search inputs.
 * Directory order can change between reads even when the same grants still hold. */
export function searchContext(
	{ visitor, actor, session }: Authenticated,
	query: string,
	rooms: ReadonlyMap<string, SegmentRoom>,
) {
	return Buffer.from(
		JSON.stringify([
			visitor.principal.id,
			actor?.provider,
			actor?.subject,
			session,
			query,
			[...rooms.values()]
				.map(
					({
						room,
						generation,
						born,
						name,
						displayName,
						helper,
						kind,
						origin,
					}) =>
						JSON.stringify([
							room,
							generation,
							born,
							name,
							displayName,
							helper,
							kind,
							origin,
						]),
				)
				.sort(),
		]),
	);
}

/** One key per reader endpoint and host lifetime. No stored results, open transactions or
 * persistent key. Encrypt the in-flight transaction ids too: they are not room data. */
export class SearchCursors {
	readonly #key = randomBytes(32);

	issue(context: Buffer, position: SearchPosition) {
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

	read(context: Buffer, token: string): SearchPosition {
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
			const position: SearchPosition = JSON.parse(payload.toString());
			if (position.expires > Date.now()) return position;
		} catch {
			// Do not distinguish a change in access, a malformed token, or a restart.
		}
		throw notFound();
	}
}
