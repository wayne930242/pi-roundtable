import type {
	BuildStep,
	PlanFault,
	PlanTurn,
	SpaceVersion,
} from "../../../src/api-types.ts";
import { LIMITS } from "../../../src/space/limits.ts";
import { locale, translate as t } from "../../lib/messages.ts";
import type { RefusedCode } from "./asks.ts";

// What the Builder's states, steps and refusals say to the person. The server's own words are
// English and for a developer.

/** No answer came, so whether it was done is not known; the same press again does it once. */
export const unheard = ({ signedOut = false } = {}): string =>
	signedOut
		? t("The sign-in has ended. Reload the page to sign in again.")
		: t("No answer came. Press again: it is never done twice.");

/** Why nothing was sent: the box is not what he pressed at any more. */
export const sentElsewhere = (): string =>
	t("Words were sent from another page just now. Look at it before you send.");
export const changedElsewhere = (): string =>
	t("This was changed on another page. Look at it, then send it.");
export const arrivedInPart = (): string =>
	t("Part of this had arrived before. Look at what is left, then send it.");

/** Why his words were not taken. They are still in the box. */
export function askRefused(code: RefusedCode): string {
	switch (code) {
		case "busy":
			return t("Wait until this step is done, then send it.");
		case "too_long":
			return t("That is too long. It takes at most {count} characters.", {
				count: LIMITS.talk,
			});
		case "too_often":
			return t("That was a lot within an hour. Send it again a little later.");
		case "too_many":
			return tooMany();
		case "archived":
			return t("This Space is archived, so it cannot be changed.");
		case "bad_request":
			return t("That could not be read. Say it in other words.");
		case "changed":
			return t("This has just changed. Look at it, then send your words.");
		case "shut":
		case "reused":
			return t("That did not arrive. Send it again.");
	}
}

/** Why a press on a drawing did nothing. */
export function pressRefused(code: RefusedCode): string {
	switch (code) {
		case "busy":
			return t("It is still at something else here. Press again after that.");
		case "too_often":
			return t("That was a lot within an hour. Press again a little later.");
		case "too_many":
			return tooMany();
		case "archived":
			return t("This Space is archived, so it cannot be changed.");
		case "changed":
			return t("This has just changed. Look again before you press.");
		default:
			return t("That did not arrive. Press again.");
	}
}

export const tooLate = (): string => t("It was too late to stop it.");

/** Why the Space does not go back to a version. */
export function versionRefused(code: RefusedCode): string {
	switch (code) {
		case "changed":
			return t("This Space has just changed. Choose again.");
		case "shut":
			return t("That version does not open any more.");
		case "archived":
			return t("This Space is archived, so it cannot be changed.");
		default:
			return t("That did not arrive. Press again.");
	}
}

const tooMany = () =>
	t(
		"You have {count} Spaces, and there is no room for more. Open one of them and adjust it instead.",
		{ count: LIMITS.spaces },
	);

/** Why it came to nothing, and what he can do now. */
export function faultText(why: PlanFault): string {
	switch (why) {
		case "no_idea":
			return t("I cannot think of a way to do that. Try other words.");
		case "no_answer":
			return t("I got stuck while thinking. Try again.");
		case "no_model":
			return t(
				"I cannot think now: the model chosen for this site is not there. Once another one is set, try again.",
			);
		case "cut":
			return t("It was cut off halfway. Try again.");
		case "queue_timeout":
			return t(
				"It has been 30 minutes, including the wait for checks. Nothing changed. Try again later.",
			);
		case "too_slow":
			return t("It took too long. Try again, or ask for a little less.");
		case "changed":
			return pressRefused("changed");
		case "moved":
			return t(
				"This Space looks different by now, so the drawing is out of date. Say it again and I draw it anew.",
			);
		case "archived":
			return t("This Space was archived meanwhile, so it cannot be changed.");
		case "signed_out":
			return t("The sign-in ended before it was done. Try again now.");
		case "knight_off":
			return t(
				"The knight who asked is gone. Ask another knight or try again here.",
			);
		case "knight_gone":
			return t("A knight in the drawing is gone. Tell me who takes over.");
		case "schedule_gone":
			return t(
				"A schedule in the drawing is gone. Tell me which one to show instead.",
			);
		case "source_gone":
			return t(
				"Some numbers in the drawing cannot be had any more. Tell me what to show instead.",
			);
		case "unfit":
			return t(
				"The drawing cannot be built any more. Say it again and I draw it anew.",
			);
		case "not_working":
			return t(
				"A button still did not do what it should after several repairs. Try again, or ask for another way.",
			);
		case "no_tester":
			return t(
				"The buttons cannot be tried out right now, and I put up nothing untried. Try again a little later.",
			);
		case "too_many":
			return tooMany();
		case "unavailable":
			return t("Something went wrong here. Try again a little later.");
	}
}

export function stepText(step: BuildStep): string {
	switch (step) {
		case "write":
			return t("Write the new part");
		case "join":
			return t("Connect it to what is recorded");
		case "try":
			return t("Try every button");
		case "swap":
			return t("Put up the new look");
	}
}

const listed = (names: readonly string[]): string =>
	new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);

/** The most names in one sentence. */
const AT_ONCE = 5;
const shortly = (names: readonly string[]): string =>
	names.length > AT_ONCE
		? t("{names} and {count} more", {
				names: names
					.slice(0, AT_ONCE)
					.reduce((first, next) => t("{first}, {next}", { first, next })),
				count: names.length - AT_ONCE,
			})
		: listed(names);

/** Who else will see it. */
export function seenText({ people, entry }: PlanTurn["seenBy"]): string {
	const names = listed(people);
	return entry
		? t("{names} will see this page too, and can record here", { names })
		: t("{names} will see this page too", { names });
}
/** Which pages go. */
export const dropsText = (drops: readonly string[]): string =>
	t("This takes away: {pages}. What was recorded there stays.", {
		pages: listed(drops),
	});
/** What else would come, look or act differently, by name. */
export const alsoTexts = ({ also }: PlanTurn): string[] => [
	...(also.added.length
		? [t("These pages come with it: {pages}", { pages: shortly(also.added) })]
		: []),
	...(also.pages.length
		? [t("These pages change too: {pages}", { pages: shortly(also.pages) })]
		: []),
	...(also.kinds.length
		? [
				t("What a record looks like changes too: {kinds}", {
					kinds: shortly(also.kinds),
				}),
			]
		: []),
];

/** What does not show everywhere, before he presses for it. */
export const elsewhereText = (parts: readonly string[]): string =>
	t(
		"{parts}: not shown on an iPhone. There it says to open it in Chrome on a computer.",
		{ parts: shortly(parts) },
	);

/** The drawing in words, for who does not see it. */
export const drawingText = ({
	space,
	page,
	parts,
}: Pick<
	NonNullable<PlanTurn["drawing"]>,
	"space" | "page" | "parts"
>): string =>
	parts.length
		? t("Drawing of {space}, page {page}. From top to bottom: {parts}.", {
				space,
				page,
				parts: listed(parts),
			})
		: t("Drawing of {space}, page {page}.", { space, page });

/** That it is as it was, after a build that came to nothing. */
export const untouched = (name: string | undefined): string =>
	name === undefined
		? t("Nothing has been put up yet.")
		: t("{name} is as it was, and every record is there.", { name });

export const wentBack = ({ when }: Pick<SpaceVersion, "when">): string =>
	t("Back to how it was on {when}", { when });
export const wentBackOne = (): string => t("Back to the version before");
