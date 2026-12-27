import {
	AttachmentLookupError,
	listAttachments,
	openAttachment,
} from "../attachments/tool-attachment.ts";
import type { ClientPort } from "../domain/client.ts";
import type { PrivateSeal } from "../domain/private-tools.ts";
import type { SessionContext } from "../domain/sessions.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { PluginError } from "../kernel/errors.ts";
import { attachReplyFile } from "../shared/reply-files.ts";
import type { PrivateToolTurn, ToolTurn } from "./define.ts";

/**
 * Thrown by a tool's `run` for a call the model should correct: the message becomes the tool's
 * error result, which the model reads. Any other error fails the call.
 */
export class ToolRefusal extends Error {
	override name = "ToolRefusal";
}

/**
 * `port` as a tool sees it in a turn: every call carries the turn's `signal` beside the caller's,
 * so stopping the turn cancels the call in flight.
 */
function clientIn(port: ClientPort, turn: AbortSignal | undefined): ClientPort {
	return {
		names: port.names,
		call: (name, args, options) => {
			const signals = [options?.signal, turn].filter(
				(signal): signal is AbortSignal => signal !== undefined,
			);
			const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
			return port.call(name, args, {
				...options,
				...(signal ? { signal } : {}),
			});
		},
	};
}

/** A relay judging a save must resolve the same home and visibility as the registered tool.
 * This metadata is not part of ToolTurn or an input field. */
const homes = new WeakMap<
	ToolTurn,
	Pick<SessionContext, "homeChannel" | "agent" | "conversation">
>();
export const toolHome = (turn: ToolTurn) => homes.get(turn);

/**
 * The turn a tool's `run` and `hold` receive, built from the session that makes the call and the
 * signal that stops it. For a call being run, `toolCallId` finds who approved it.
 */
export function toolTurn(
	context: SessionContext,
	signal: AbortSignal | undefined,
	toolCallId?: string,
): PrivateToolTurn {
	const origin = context.origin?.();
	const provenance = context.provenance?.();
	const handle = context.handle?.();
	const approvedBy =
		toolCallId === undefined ? undefined : context.approvedBy?.(toolCallId);
	const approvedPrompt =
		toolCallId === undefined ? undefined : context.approvedPrompt?.(toolCallId);
	const client = context.client?.();
	const speaker = context.speaker();
	const turn: PrivateToolTurn = {
		speaker,
		byMessage:
			speaker?.tier === "owner" &&
			!!speaker.principalId &&
			speaker.principalId !== SYSTEM_PRINCIPAL &&
			!provenance &&
			!handle?.cause &&
			!handle?.generated &&
			context.byMessage?.() === true,
		waitForOwner: (ask) =>
			context.waitForOwner ? context.waitForOwner(ask) : ask(),
		...(provenance ? { provenance } : {}),
		...(context.helperHandoff?.() && { helperHandoff: true }),
		...(handle ? { handle } : {}),
		channel: context.turnChannel,
		agent: context.agent,
		signal,
		...(origin === undefined ? {} : { origin }),
		...(approvedBy === undefined ? {} : { approvedBy }),
		...(approvedPrompt === undefined ? {} : { approvedPrompt }),
		...(client === undefined ? {} : { client: clientIn(client, signal) }),
		...(context.workspace ? { workspace: context.workspace } : {}),
		// The type gives it to private tools alone; `privateRun` makes it work for their run.
		keepPrivate: () => {
			throw new PluginError(
				"turn.keepPrivate works only in the run of a tool defined with private: true. Set it on the tool, or leave the call out.",
			);
		},
		attachFile: attachReplyFile,
		attachments: async () =>
			context.attachmentDir === undefined
				? []
				: listAttachments(context.attachmentDir),
		attachment: async (file) => {
			if (context.attachmentDir === undefined)
				throw new ToolRefusal("this session keeps no attachments");
			try {
				return await openAttachment(context.attachmentDir, file);
			} catch (error) {
				if (error instanceof AttachmentLookupError)
					throw new ToolRefusal(error.message);
				throw error;
			}
		},
	};
	const { homeChannel, agent, conversation } = context;
	homes.set(turn, { homeChannel, agent, conversation });
	return turn;
}

/**
 * Lets a private tool's `run` name whose data its call holds. The answer gives what the call's
 * result records: that principal, or the speaker the turn started with when `run` named none.
 */
export function privateRun(turn: PrivateToolTurn): () => PrivateSeal {
	let privateTo = turn.speaker?.principalId;
	let named = false;
	let host = false;
	let soleOwner: string | undefined;
	turn.keepPrivate = (principalId, options) => {
		if (typeof principalId !== "string" || principalId === "")
			throw new PluginError(
				"turn.keepPrivate needs the principal id whose data the call holds.",
			);
		if (named && principalId !== privateTo)
			throw new PluginError(
				"turn.keepPrivate already named another principal: one call holds one person's data.",
			);
		privateTo = principalId;
		named = true;
		soleOwner = options?.host === "sole-owner" ? principalId : undefined;
		host = options?.host === true || soleOwner !== undefined;
	};
	return () => ({
		...(privateTo === undefined ? {} : { privateTo }),
		...(host ? { host } : {}),
		...(soleOwner === undefined ? {} : { soleOwner }),
		sealed: true,
	});
}
