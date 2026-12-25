import type { OnceInput } from "./api-types.ts";

/**
 * What an owner does with a Space as a whole. Below `<mount>/api`, for its owner alone:
 *
 * | Asked | Answered |
 * |---|---|
 * | `GET spaces/:id/shares` | `SharesView` |
 * | `PUT spaces/:id/shares/:person` `OnceInput` | `SpaceChanged`: this person sees it from now on |
 * | `DELETE spaces/:id/shares/:person` `OnceInput` | `SpaceChanged`: with the next request he does not |
 * | `GET spaces/:id/seen`, `GET spaces/:id/seen/data` | the `SpaceView` and `SpaceData` that such a person gets |
 * | `PATCH spaces/:id/name` `NameAsk` | `SpaceChanged` |
 * | `POST spaces/:id/archive` `OnceInput` | `SpaceArchived` |
 * | `POST spaces/:id/restore` `ReturnAsk` | `SpaceReturned` |
 *
 * A refusal is a `SpaceRefusal`, or `too_many` where there is no room for one more Space:
 * `gone` for a person who cannot sign in here, `changed` for an undo that comes too late.
 */
export interface SharesView {
	/** Those who see it first, then who else can sign in here. */
	people: SharePerson[];
}
export interface SharePerson {
	id: string;
	name: string;
	/** He sees it. */
	sees?: true;
}
export interface SpaceChanged {
	rev: number;
}
export interface NameAsk extends OnceInput {
	/** At most `LIMITS.name` characters. */
	name: string;
}
export interface SpaceArchived extends SpaceChanged {
	/** The titles of the schedules that were stopped with it. */
	paused: string[];
	/** Those that this host cannot stop, which go on. */
	going: string[];
}
export interface ReturnAsk extends OnceInput {
	/**
	 * The `requestId` it was archived with: then its schedules go on and the same people see it, as
	 * far as nothing of that was changed since. Without it the Space comes back alone.
	 */
	undo?: string;
}
export interface SpaceReturned extends SpaceChanged {
	/** The titles of its schedules that are still paused. */
	paused: string[];
}
