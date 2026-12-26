import type { Cloth, OnceInput } from "./api-types.ts";

/**
 * What an owner does with a Space as a whole. Below `<mount>/api`, for its owner alone:
 *
 * | Asked | Answered |
 * |---|---|
 * | `GET spaces/:id/shares` | `SharesView` |
 * | `POST spaces/:id/guests` `InviteGuest` | `GuestInvited`; `bad_request` for the address, `gone` for an owner, `full` at the limit |
 * | `DELETE spaces/guests/:guest` `OnceInput` | `{ ended: true }` |
 * | `PUT spaces/:id/shares/:person` `OnceInput` | `SpaceShared`: this person sees it from now on |
 * | `DELETE spaces/:id/shares/:person` `OnceInput` | `SpaceShared`: with the next request he does not |
 * | `GET spaces/:id/seen`, `GET spaces/:id/seen/data` | the `SpaceView` and `SpaceData` that such a person gets |
 * | `PATCH spaces/:id/name` `NameAsk` | `SpaceChanged` |
 * | `POST spaces/:id/archive` `OnceInput` | `SpaceShelved` |
 * | `POST spaces/:id/restore` `ReturnAsk` | `SpaceShelved` |
 *
 * A refusal is a `SpaceRefusal`, or `too_many` where there is no room for one more Space:
 * `gone` for a person who cannot sign in here, `changed` for an undo that comes too late.
 */
export interface SharesView {
	/** Those who see it first, then who else can sign in here. */
	people: SharePerson[];
	/** Absent when the guest entry is off. Count includes lapsed invitations. */
	guests?: { count: number; limit: number; link: string };
}
export interface InviteGuest extends OnceInput {
	address: string;
}
export interface GuestInvitation {
	address: string;
	state: "waiting" | "active" | "lapsed";
	/** ISO dates. Only an unused invitation lapses. */
	invitedAt: string;
	lapsesAt: string;
	boundAt?: string;
	link: string;
	/** Names of all Spaces it grants, including the present one if shared. */
	spaces: string[];
	/** In the same order, including when two Spaces have the same name. */
	cloths?: Cloth[];
	/** This Space is shared, even if the person cannot see it yet. */
	shared: boolean;
}
export interface GuestInvited {
	person: SharePerson & { guest: GuestInvitation };
}
export interface SharePerson {
	id: string;
	name: string;
	/** When present, name is the Google name, or the invited address before sign-in. */
	guest?: GuestInvitation;
	/** He sees it. */
	sees?: true;
	/** The share remains in place, but the person cannot see it now. */
	resting?: "disabled" | "login";
}
export interface SpaceChanged {
	rev: number;
}
export interface NameAsk extends OnceInput {
	/** At most `LIMITS.name` characters. */
	name: string;
}
/**
 * How the Space stands after a request, and not what came of that request: one that is asked for
 * again does nothing more, and hears what somebody made of it since.
 */
export interface SpaceNow extends SpaceChanged {
	archived: boolean;
	/** Who else sees it, by name; nobody while it is archived. */
	people: string[];
}
export interface SpaceShared extends SpaceNow {
	/** The person that was asked for is among them. */
	sees: boolean;
	/** For a guest: whether the grant exists, including while waiting for sign-in. */
	shared?: boolean;
}
export interface SpaceShelved extends SpaceNow {
	/** The titles of the schedules it shows that stand still. */
	paused: string[];
	/** Those that were to stop with it and go on, since this host cannot pause them. */
	going: string[];
}
export interface ReturnAsk extends OnceInput {
	/**
	 * The `requestId` it was archived with: then its schedules go on and the same people see it, as
	 * far as nothing of that was changed since. Without it the Space comes back alone.
	 */
	undo?: string;
}
