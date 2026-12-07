import { definePlugin, parseChannelKey, THE_SPEAKER } from "pi-roundtable";
import { DISCORD } from "pi-roundtable/discord";
import { ownerAttachmentDir, turnAssembly } from "pi-roundtable/kit";

/** The kind of the tavern's conversations. */
const TAVERN = "tavern";

/**
 * A claim that opts in to channel context: in the Discord channels it owns it answers only the
 * messages that mention the assistant or reply to it, and each turn also reads what the others
 * said there since the assistant last posted, with the pictures posted there. `turnAssembly`
 * builds the turn: the message, its reply quote and forward, its own files, then the context's
 * text and images. The context is public channel text; the people who wrote it do not become
 * speakers. The files are saved under `dataDir`, the host's data directory.
 */
export function tavern(channelIds: readonly string[], dataDir: string) {
	return definePlugin({
		name: "tavern",
		setup: ({ turns, services, logger }) => {
			const discord = services.get(DISCORD);
			const assembly = turnAssembly({
				attachmentDir: (channel) => ownerAttachmentDir(dataDir, channel),
				logger,
				context: { read: discord.channelContext, options: { keep: 20 } },
			});
			return {
				personas: [
					{
						kind: TAVERN,
						prompt: () =>
							"You keep the tavern's table. Answer the person who addressed you.",
					},
				],
				channels: [
					{
						name: "tavern",
						priority: 10,
						owns: (channel) => {
							const { surface, id } = parseChannelKey(channel);
							return surface === "discord" && channelIds.includes(id);
						},
						admit: (message) => {
							const { speaker } = message;
							if (message.authorIsBot || !speaker) return undefined;
							if (!message.mentionsBot && !message.repliesToBot)
								return undefined;
							return {
								kind: "turn",
								run: async () => {
									// Once per answered message, inside `run`: what it reads is not read again.
									const turn = await assembly.turn(message, {
										forwarder: THE_SPEAKER,
									});
									await turns.run({
										channel: message.channel,
										kind: TAVERN,
										text: turn.text,
										attachments: turn.attachments,
										speaker,
									});
								},
								failure: "a tavern turn failed",
							};
						},
						startFresh: async () => TAVERN,
					},
				],
			};
		},
	});
}
