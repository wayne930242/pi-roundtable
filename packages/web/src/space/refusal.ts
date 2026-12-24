import { HttpError } from "../app/api-http.ts";
import type {
	BuilderRefusal,
	BuilderRefusalCode,
	SpaceRecord,
	SpaceRefusal,
	SpaceRefusalCode,
} from "./api-types.ts";

const SAID: Record<
	SpaceRefusalCode | BuilderRefusalCode,
	[status: number, error: string]
> = {
	bad_request: [400, "Invalid Space request."],
	values: [400, "Some values do not fit their fields."],
	too_long: [400, "That is too long."],
	changed: [409, "This Space has changed. Read it again."],
	stale: [409, "This record has changed."],
	reused: [409, "That request ID has already done something else."],
	full: [409, "This Space holds as many records as it can."],
	archived: [409, "This Space is archived."],
	busy: [409, "The Builder is still at work here."],
	too_often: [429, "That is as many requests as an hour takes."],
	too_many: [409, "There are as many Spaces as one owner can have."],
	shut: [409, "That version does not open on this host."],
	unavailable: [500, "This Space is unavailable."],
};

/** A refusal the page can word: the reason by its code. */
export class SpaceError extends HttpError {
	constructor(
		readonly code: SpaceRefusalCode | BuilderRefusalCode,
		readonly more: Pick<SpaceRefusal, "fields"> & {
			current?: SpaceRecord;
		} = {},
	) {
		super(...SAID[code]);
	}
	get body(): SpaceRefusal | BuilderRefusal {
		return { error: this.message, code: this.code, ...this.more } as
			| SpaceRefusal
			| BuilderRefusal;
	}
}
export const badRequest = () => new SpaceError("bad_request");
