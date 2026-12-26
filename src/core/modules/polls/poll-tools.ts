import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ChannelKey } from "../../domain/conversation.ts";
import { PollError } from "../../domain/errors.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { timeZone, zonedStamp } from "../../kernel/time.ts";
import {
	stringList,
	type TextToolDef,
	type ToolInput,
	textToolsExtension,
} from "../../runtime/text-tools.ts";
import type { PollService } from "./poll-service.ts";

/** The poll tools' names. */
export const POLL_TOOLS = ["poll_create", "poll_end"] as const;

/** Who the running turn is for; the tools refuse in a turn nobody is named for. */
function speakerOf(speaker: () => Speaker | undefined): Speaker {
	const found = speaker();
	if (!found)
		throw new PollError(
			"A poll is started or ended only in a turn someone is named for: the poll is theirs.",
		);
	return found;
}

function integerOf(input: ToolInput, key: string): number | undefined {
	const value = input[key];
	return typeof value === "number" && Number.isInteger(value)
		? value
		: undefined;
}

/**
 * `poll_create` and `poll_end` for one conversation, posting in `channel`: the turn's own, where
 * the results come back.
 */
export function pollTools(
	service: PollService,
	channel: () => ChannelKey,
	speaker: () => Speaker | undefined,
	helperHandoff?: () => true | undefined,
): TextToolDef[] {
	const { rules } = service;
	const longestDays = Math.floor(rules.maxDurationMs / 86_400_000);
	return [
		{
			name: "poll_create",
			label: "Create poll",
			description: `Post a poll in this conversation that everyone who can see it may vote in, open for closes_in_minutes (${Math.ceil(rules.minDurationMs / 60_000)} minute to ${longestDays} days); at most ${rules.maxOpen} polls are open in one conversation. It returns at once: do not wait for votes in this turn. When the poll ends, at its deadline or through poll_end, its results (the votes of each answer and who voted) come back to you as data in a new turn of their own. A poll decides nothing by itself and approves no action.`,
			parameters: Type.Object({
				question: Type.String({ description: "The question, short." }),
				answers: Type.Array(Type.String(), {
					description: "The answers to choose from, in order; at least two.",
				}),
				multi: Type.Optional(
					Type.Boolean({
						description: "Whether a voter may pick more than one answer.",
					}),
				),
				closes_in_minutes: Type.Integer({
					description: "How long the poll stays open, in minutes.",
				}),
			}),
			run: async (input) => {
				const question = input.question;
				const answers = stringList(input, "answers");
				const minutes = integerOf(input, "closes_in_minutes");
				if (typeof question !== "string")
					throw new PollError("question is required.");
				if (!answers) throw new PollError("answers is a list of texts.");
				if (minutes === undefined)
					throw new PollError("closes_in_minutes is a whole number.");
				const poll = await service.create(
					channel(),
					speakerOf(speaker),
					{
						question,
						answers,
						multi: input.multi === true,
						closesInMinutes: minutes,
					},
					helperHandoff?.(),
				);
				return `Poll #${poll.id} is open until ${zonedStamp(poll.closesAt)} (${timeZone()}). Its results come back to you in a new turn when it ends; do not wait for them in this turn.`;
			},
		},
		{
			name: "poll_end",
			label: "End poll",
			description:
				"End an open poll of this conversation before its deadline: give poll_id, or leave it out to end every open poll here that you may end. Only the person who started a poll, or an owner, may end it. Its results come back to you in a new turn after this one.",
			parameters: Type.Object({
				poll_id: Type.Optional(
					Type.Integer({ description: "The poll's number, from poll_create." }),
				),
			}),
			run: async (input) => {
				const { ended, others } = await service.end(
					channel(),
					speakerOf(speaker),
					integerOf(input, "poll_id"),
				);
				const left =
					others.length > 0
						? ` Still open, as they are someone else's: ${others.map((poll) => `#${poll.id}`).join(", ")}.`
						: "";
				if (ended.length === 0)
					return `No poll was ended: it was ending already.${left}`;
				return `Ended ${ended.map((poll) => `poll #${poll.id}`).join(", ")}. The results come back to you in a new turn after this one.${left}`;
			},
		},
	];
}

/** The poll tools as a session extension. */
export function pollsExtension(
	service: PollService,
	channel: () => ChannelKey,
	speaker: () => Speaker | undefined,
	helperHandoff?: () => true | undefined,
): ExtensionFactory {
	return textToolsExtension(
		pollTools(service, channel, speaker, helperHandoff),
		PollError,
	);
}
