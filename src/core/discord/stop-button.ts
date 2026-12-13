import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	type Client,
	Events,
	type Interaction,
	MessageFlags,
} from "discord.js";
import type { ConversationPort } from "../contract/channels.ts";
import {
	channelKey,
	type StopHandle,
	type StopOptions,
} from "../contract/surface.ts";
import type { TurnProgress } from "../domain/progress.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { messages } from "../i18n/index.ts";
import type { CommandGuard, InteractionModule } from "./interaction-module.ts";

export const STOP_BUTTON_ID = "roundtable:stop";
const interval = 5000;

function stopPanel(content: string) {
	return {
		content,
		components: [
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setCustomId(STOP_BUTTON_ID)
					.setLabel(messages().stopLabel)
					.setEmoji("⏹️")
					.setStyle(ButtonStyle.Danger),
			),
		],
	};
}

type Action = Parameters<ReturnType<typeof messages>["stopStatus"]>[0];
const categories = new Map<string, Action>([
	["web_search", "search"],
	["fetch_content", "reading"],
	["get_search_content", "reading"],
	["image_generate", "image"],
	["generate_image", "image"],
	["gif_search", "media"],
	["youtube_search", "media"],
	["read_attachment", "attachment"],
	["bash", "processing"],
	["read", "processing"],
	["write", "processing"],
	["edit", "processing"],
	["dispatch_to_profile", "subtask"],
]);

function status(
	active: Map<string, Action>,
	completed: number,
	seconds: number,
) {
	let action: Action = active.size
		? "subtask"
		: completed
			? "reply"
			: "working";
	for (const value of active.values()) {
		if (value === "subtask" && active.size > 1) continue;
		action = value;
		if (value !== "working") break;
	}

	const text = messages();
	return text.stopNote(text.stopStatus(action), seconds, completed);
}

interface PanelMessage {
	id: string;
	edit(content: string): Promise<unknown>;
	delete(): Promise<unknown>;
}
interface Panel {
	hide: StopHandle;
	options: StopOptions;
	message?: PanelMessage;
}
const clock = {
	now: () => Date.now(),
	schedule: (tick: () => Promise<void>, delay: number) => {
		const timer = setTimeout(() => void tick(), delay);
		return () => clearTimeout(timer);
	},
};

/** One registry per connected surface. Only the message returned by send can authorize a click. */
export class StopPanels {
	readonly #current = new Map<ChannelKey, Panel>();
	readonly #clock: typeof clock;
	#closed = false;
	constructor(time = clock) {
		this.#clock = time;
	}

	show(
		channel: ChannelKey,
		options: StopOptions,
		sendable: () => Promise<{
			send(payload: ReturnType<typeof stopPanel>): Promise<PanelMessage>;
		}>,
		warn: (error: unknown, what: string) => void,
	): StopHandle {
		if (this.#closed) return () => undefined;
		this.#current.get(channel)?.hide();
		const started = this.#clock.now();
		const active = new Map<string, Action>();
		let completed = 0;
		let dirty = true;
		let updated = started;
		const current = () => this.#current.get(channel) === panel;
		const remove = async (message: PanelMessage) => {
			try {
				await message.delete();
			} catch (error) {
				warn(error, "stop panel not removed");
			}
		};
		const hide = () => {
			if (!current()) return;
			this.#current.delete(channel);
			cancel();
			if (panel.message) void remove(panel.message);
		};
		const progress = (event: TurnProgress) => {
			if (!current()) return;
			if (event.type === "tool_start")
				active.set(event.id, categories.get(event.tool) ?? "working");
			else if (event.type === "tool_end" && active.delete(event.id))
				completed++;
			else return;
			dirty = true;
		};
		const panel: Panel = {
			hide: Object.assign(hide, { progress }),
			options: { ...options },
		};
		this.#current.set(channel, panel);
		const render = () => {
			dirty = false;
			updated = this.#clock.now();
			return status(active, completed, Math.floor((updated - started) / 1000));
		};
		// Schedule only after I/O settles. Events during a send/edit dirty the next snapshot.
		const tick = async () => {
			if (!current()) return;
			try {
				if (!panel.message) {
					const target = await sendable();
					if (!current()) return;
					const message = await target.send(stopPanel(render()));
					if (!current()) return remove(message);
					panel.message = message;
				} else if (dirty || this.#clock.now() - updated >= 15000) {
					await panel.message.edit(render());
				}
			} catch (error) {
				warn(
					error,
					panel.message ? "stop panel not updated" : "stop panel not shown",
				);
				if (
					!panel.message ||
					(error instanceof Error && "code" in error && error.code === 10008)
				)
					hide();
			}
			if (current()) cancel = this.#clock.schedule(tick, interval);
		};
		let cancel = this.#clock.schedule(tick, interval);
		return panel.hide;
	}
	progress(channel: ChannelKey, event: TurnProgress) {
		this.#current.get(channel)?.hide.progress?.(event);
	}
	listen(client: Client) {
		client.on(Events.MessageDelete, (m) =>
			this.deleted(channelKey("discord", m.channelId), m.id),
		);
		client.on(Events.MessageBulkDelete, (batch) => {
			for (const m of batch.values())
				this.deleted(channelKey("discord", m.channelId), m.id);
		});
	}
	deleted(channel: ChannelKey, id: string) {
		const panel = this.#current.get(channel);
		if (panel?.message?.id === id) {
			delete panel.message;
			panel.hide();
		}
	}
	close() {
		this.#closed = true;
		for (const panel of this.#current.values()) panel.hide();
	}

	async press(
		channel: ChannelKey,
		id: string,
		user: string,
		allows: () => Promise<boolean>,
		conversations: Pick<ConversationPort, "stop">,
	) {
		const panel = this.#current.get(channel);
		const text = messages();
		if (!id || !panel || panel.message?.id !== id) return text.stopIdle;
		if (
			!(panel.options.requesterId && panel.options.requesterId === user) &&
			!(await allows())
		)
			return text.stopOwnerOnly;
		if (this.#current.get(channel) !== panel) return text.stopIdle;
		// Consume before invoking either synchronous stop, including a bound run that already ended.
		panel.hide();
		const stopped = panel.options.stop
			? panel.options.stop()
			: conversations.stop(channel);
		return stopped ? text.stopDone : text.stopIdle;
	}
}

export function stopButtonModule(options: {
	guard: Pick<CommandGuard, "allows">;
	conversations: Pick<ConversationPort, "stop">;
	panels: StopPanels;
}): InteractionModule {
	return {
		commands: () => [],
		handle: async (interaction: Interaction) => {
			if (!interaction.isButton() || interaction.customId !== STOP_BUTTON_ID)
				return false;
			const content = await options.panels.press(
				channelKey("discord", interaction.channelId),
				interaction.message?.id,
				interaction.user.id,
				async () => options.guard.allows(interaction),
				options.conversations,
			);
			await interaction.reply({ content, flags: MessageFlags.Ephemeral });
			return true;
		},
	};
}
