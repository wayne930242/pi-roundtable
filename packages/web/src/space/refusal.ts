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
