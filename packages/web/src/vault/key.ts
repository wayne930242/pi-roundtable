import { createHash } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	openSync,
	readFileSync,
} from "node:fs";
import { isAbsolute } from "node:path";
import type { VaultState } from "./types.ts";

interface KeyRing {
	state: VaultState;
	keys: Map<string, Buffer>;
}

/** Read once at boot. Check the open descriptor, not the path before a second open. */
export function readVaultKeys(path?: string): KeyRing {
	const keys = new Map<string, Buffer>();
	if (path === undefined)
		return { state: { ready: false, reason: "not-set-up" }, keys };
	try {
		if (!isAbsolute(path))
			return { state: { ready: false, reason: "unreadable" }, keys };
		const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
		try {
			const file = fstatSync(fd);
			if (!file.isFile())
				return { state: { ready: false, reason: "unreadable" }, keys };
			// Another account that owns the file can read and replace it, whatever its mode.
			const foreign = file.uid !== 0 && file.uid !== process.getuid?.();
			if (foreign || (file.mode & 0o066) !== 0)
				return { state: { ready: false, reason: "too-open" }, keys };
			const text = readFileSync(fd, "utf8").replace(/\r?\n$/, "");
			for (const line of text.split(/\r?\n/)) {
				const key = Buffer.from(line, "base64url");
				if (key.length !== 32 || key.toString("base64url") !== line) {
					return {
						state: { ready: false, reason: "malformed" },
						keys: new Map(),
					};
				}
				const id = createHash("sha256")
					.update("rt-vault-key")
					.update(key)
					.digest("hex")
					.slice(0, 16);
				keys.set(id, key);
			}
			return { state: { ready: true }, keys };
		} finally {
			closeSync(fd);
		}
	} catch {
		return { state: { ready: false, reason: "unreadable" }, keys: new Map() };
	}
}
