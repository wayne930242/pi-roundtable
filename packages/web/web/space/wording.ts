import type { ValueFault } from "../../src/api-types.ts";
import { LIMITS } from "../../src/space/limits.ts";
import type { Field, Id, Kind } from "../../src/space/types.ts";
import { translate as t } from "../lib/messages.ts";
import { ownerCopy } from "./owner-copy.ts";
import type { Refused } from "./writes.ts";

/** What a refusal says to the person. The server's own words are English and for a developer. */
export function refusalText({ code }: Pick<Refused, "code">): string {
	switch (code) {
		case "values":
			return t("Some of this does not fit its field.");
		case "too_long":
			return t("That is too long to keep.");
		case "changed":
			return t("This page has just changed. Press again.");
		case "stale":
			return t("It was changed elsewhere meanwhile.");
		case "reused":
			return t("That did not go through. Press again.");
		case "full":
			return t("This Space holds as many records as it can.");
		case "enough":
			return t(
				"You added {count} entries here today. You can go on tomorrow.",
				{
					count: LIMITS.sharedDay,
				},
			);
		case "archived":
			return t("This Space is archived. It takes no entry.");
		case "gone":
			return t("What this needs is not there any more.");
		case "running":
			return t("It is running already.");
		case "asked":
			return t("It is in line already, and starts soon.");
		case "paused":
			return t("It is paused, so it cannot run now.");
		case "once":
			return t("It runs a single time, at its own time.");
		case "closed":
			return t("The task it belongs to is over.");
		case "passed":
			return ownerCopy?.passed() ?? t("That could not be saved.");
		case "no_pause":
			return t("This host cannot pause it. It still runs.");
		case "bad_request":
			return t("That could not be saved.");
	}
}

/** Why nothing was saved: the form is not what he pressed at any more. */
export const savedElsewhere = (): string =>
	t("An entry was saved here from another page. Look before you save.");
export const typedElsewhere = (): string =>
	t("This was changed on another page. Look at it, then save it.");
export const sameElsewhere = (): string =>
	t(
		"The same went out from another page, and it is not sure whether it was saved. If this is another entry, save it again.",
	);

/** What is wrong with a value, at its field. */
function faultText(fault: ValueFault, { name, min, max, step }: Field): string {
	switch (fault) {
		case "missing":
			return t("{name} is still empty.", { name });
		case "wrong_type":
			return t("{name} has to be a number.", { name });
		case "too_small":
			return t("{name} is {min} or more.", { name, min: min ?? "" });
		case "too_large":
			return t("{name} is {max} or less.", { name, max: max ?? "" });
		case "off_step":
			return t("{name} goes in steps of {step}.", { name, step: step ?? "" });
		case "no_choice":
			return t("Choose one for {name}.", { name });
		case "bad_text":
			return t("{name} holds a character that cannot be kept.", { name });
	}
}

export const faultsOf = (
	kind: Kind,
	faults: Readonly<Record<Id, ValueFault>>,
): Record<Id, string> =>
	Object.fromEntries(
		kind.fields.flatMap((field) => {
			const fault = faults[field.id];
			return fault ? [[field.id, faultText(fault, field)]] : [];
		}),
	);
