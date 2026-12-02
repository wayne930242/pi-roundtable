import { lstat } from "node:fs/promises";
import type { RunnerHost } from "../host.ts";

/**
 * A host for tests that run without root: commands run as the test's own user, ownership changes
 * and kills are only recorded. Never used by the runner itself.
 */
export function unprivilegedHost(): RunnerHost & {
	chowned: { path: string; uid: number }[];
	killed: number[];
	ran: { uid: number; argv: string[] }[];
} {
	const chowned: { path: string; uid: number }[] = [];
	const killed: number[] = [];
	const ran: { uid: number; argv: string[] }[] = [];
	return {
		chowned,
		killed,
		ran,
		asUser: (uid, argv) => {
			ran.push({ uid, argv: [...argv] });
			return [...argv];
		},
		chown: async (path, uid) => {
			chowned.push({ path, uid });
		},
		// The uid a chown last gave the path, else its real owner.
		ownerOf: async (path) =>
			chowned.findLast((entry) => entry.path === path)?.uid ??
			(await lstat(path)).uid,
		killUser: async (uid) => {
			killed.push(uid);
		},
	};
}
