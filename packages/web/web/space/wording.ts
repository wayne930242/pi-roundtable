import type { ValueFault } from "../../src/api-types.ts";
import type { Field, Id, Kind } from "../../src/space/types.ts";
import { translate as t } from "../lib/messages.ts";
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
		case "archived":
			return t("This Space is archived. It takes no entry.");
		case "gone":
			return t("It is not there any more.");
		case "signed_out":
			return t("The sign-in has ended. Reload the page to sign in again.");
		case "bad_request":
			return t("That could not be saved.");
	}
}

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
