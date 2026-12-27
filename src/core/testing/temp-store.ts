import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A directory of its own under the system's temporary one, made by its first writer and not here:
 * most tests never write, and `bun test` ends without an `exit` event that could remove it later.
 */
export function tempStore(prefix: string) {
	const path = join(tmpdir(), `${prefix}${randomUUID()}`);
	return {
		path,
		remove: () => rmSync(path, { recursive: true, force: true }),
	};
}
