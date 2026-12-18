import type { ChannelKey } from "../domain/sessions.ts";
import type { ActorFacts } from "./actor-facts.ts";
import type { IdentityRef } from "./principal-store.ts";
import type { Speaker } from "./speakers.ts";

// Legacy ids can equal a principal id. Keep the authenticated login off the
// public speaker and serialized messages, but carry it across core snapshots.
const logins = new WeakMap<Speaker, Readonly<IdentityRef>>();
export function contactLogin(speaker: Speaker | undefined) {
	return speaker && logins.get(speaker);
}

export function withLogin<T extends Speaker | undefined>(
	speaker: T,
	login: IdentityRef | undefined,
): T {
	if (speaker && login)
		logins.set(
			speaker,
			Object.freeze({ provider: login.provider, subject: login.subject }),
		);
	return speaker;
}

export function snapshotSpeaker(speaker: Speaker) {
	return withLogin(Object.freeze({ ...speaker }), contactLogin(speaker));
}

/**
 * A person a surface reports, assessed before any claim takes their message: who they would be,
 * with nothing written yet.
 */
export interface Contact {
	/** The speaker they would be: their principal's, or at a first contact the principal they would claim or be admitted as. */
	readonly speaker: Speaker;
	/**
	 * Records the contact once a claim takes their message: claims their 0.8 principal or admits
	 * them first, then records them as seen. The speaker they are now, whose principal differs from
	 * the assessed one only when another process linked them meanwhile; undefined when they are no
	 * one now.
	 */
	take(): Promise<Speaker | undefined>;
}

/** Assesses the people of messages before a claim takes them, so nobody's message that no claim serves writes anything. Core-internal: the router's. */
export interface ContactAssessor {
	assess(
		facts: ActorFacts,
		scope?: { conversation?: ChannelKey },
	): Promise<Contact | undefined>;
}
