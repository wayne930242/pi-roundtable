// Plugin helpers, versioned like the main entry; see the plugin guide.

export {
	channelSegment,
	ownerAttachmentDir,
} from "../core/attachments/attachment-dir.ts";
export { prepareImageBytes } from "../core/attachments/image-prep.ts";
export { ImagePreparationError } from "../core/attachments/image-preparation-error.ts";
export { withAttachmentsBlock } from "../core/attachments/prompt-block.ts";
export {
	SQUARE_PNG_MAX_SIDE,
	type SquarePngOptions,
	squarePng,
} from "../core/attachments/square-png.ts";
export { attachmentsOf } from "../core/attachments/turn-attachments.ts";
export { discordKey } from "../core/contract/discord-key.ts";
export type { ChannelQueue } from "../core/routing/channel-queue.ts";
export { channelQueue } from "../core/routing/channel-queue.ts";
export { withReference } from "../core/routing/message-text.ts";
export { answersAuthor } from "../core/routing/peer-bots.ts";
export { ownQuestion } from "../core/routing/question-origin.ts";
export { outcome, settleTurn } from "../core/routing/settle-turn.ts";
export type {
	AssembledTurn,
	CollectAttachments,
	ContextFileOptions,
	TurnAssembly,
	TurnAssemblyOptions,
	TurnContextPolicy,
	TurnContextReader,
} from "../core/routing/turn-assembly.ts";
export { turnAssembly } from "../core/routing/turn-assembly.ts";
