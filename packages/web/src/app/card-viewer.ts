import type { Visitor } from "../visitors.ts";
import { type Viewer, viewerOf } from "../web-app.ts";

/** A verifier can reuse its actor's roles array. Pin the inputs the room actually saw. */
export function cardViewer(visitor: Visitor): Viewer {
	return { ...viewerOf(visitor), roles: [...visitor.roles] };
}

export function sameRoles(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((role, i) => role === b[i]);
}

export function sameCardViewer(a: Viewer, b: Viewer): boolean {
	return (
		a.principalId === b.principalId &&
		a.speakerId === b.speakerId &&
		a.tier === b.tier &&
		a.name === b.name &&
		sameRoles(a.roles, b.roles)
	);
}
