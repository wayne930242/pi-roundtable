import { HttpError } from "../app/api-http.ts";
import type {
	SpaceRecord,
	SpaceRefusal,
	SpaceRefusalCode,
} from "./api-types.ts";

const SAID: Record<SpaceRefusalCode, [status: number, error: string]> = {
	bad_request: [400, "Invalid Space request."],
	values: [400, "Some values do not fit their fields."],
	too_long: [400, "The record is too long."],
	changed: [409, "This Space has changed. Read it again."],
	stale: [409, "This record has changed."],
	reused: [409, "That request ID has already done something else."],
	full: [409, "This Space holds as many records as it can."],
	archived: [409, "This Space is archived."],
	gone: [409, "What this part names is not there any more."],
	running: [409, "It is running already."],
	asked: [409, "A run of this schedule is asked for already."],
	paused: [409, "This schedule is paused."],
	once: [409, "This schedule runs a single time, at its own time."],
	closed: [409, "The task of this schedule is over."],
	passed: [409, "That time has passed. The schedule needs a new one."],
	no_pause: [409, "This host cannot pause schedules."],
	unavailable: [500, "This Space is unavailable."],
};

/** A refusal the page can word: the reason by its code. */
export class SpaceError extends HttpError {
	constructor(
		readonly code: SpaceRefusalCode,
		readonly more: Pick<SpaceRefusal, "fields"> & {
			current?: SpaceRecord;
		} = {},
	) {
		super(...SAID[code]);
	}
	get body(): SpaceRefusal {
		return { error: this.message, code: this.code, ...this.more };
	}
}
export const badRequest = () => new SpaceError("bad_request");
