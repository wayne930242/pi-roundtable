import {
	type AgentRuntime,
	type ChannelKey,
	type ChatSurface,
	type InboundMessage,
	type OutboundReply,
	PluginError,
	type PromptScope,
	type Prompts,
	parseChannelKey,
	type TranscriptEntry,
	type TurnProgress,
} from "pi-roundtable";
import { textFor } from "pi-roundtable/kit";
import type { PromptDesk } from "./prompts.ts";
import type { ServerFrame } from "./protocol.ts";

export interface WebSurfaceOptions extends Pick<ChatSurface, "blocks"> {
	/** The key prefix of the conversations, such as "web". */
	surface: string;
	/** Whose a conversation is, by its id; undefined while the process has not seen it. */
	principalOf(conversation: string): string | undefined;
	/** Sends a frame to every connection of a person. */
	send(principal: string, frame: ServerFrame): void;
	prompts: PromptDesk;
	/** The model's formatting guidance. Default: full Markdown and the supported block kinds. */
	formatting?: string | false;
}

/**
 * What the model is told about the web chat's rendering, as the surface's `formatting`. English:
 * it is model-facing text, not a message-catalog string.
 */
const WEB_FORMATTING =
	"Reply formatting (web chat): full Markdown renders, including tables, headings, lists, quotes, links, inline code and fenced code blocks.";

type Blocks = NonNullable<ChatSurface["blocks"]>;

/** Each kind a host may configure has a matching hint for the model. */
const BLOCK_HINTS = {
	alert: "a GitHub alert quote starting with > [!NOTE], not a fence",
	cards: "YAML list of {title, body, tone}",
	mermaid: "Mermaid source",
	mindmap: "indented Markdown list with one root",
	diff: "unified diff",
	table: "YAML {columns: [name, ...], rows: [[cell, ...], ...]}",
	steps: "YAML {items: [{title, status: done|doing|todo|blocked, body}]}",
	stats: "YAML list of {label, value, delta, note}",
	tree: "one name per line, two spaces per level, folder names end in /",
	options: "YAML list of {title, body, recommended}; choose one",
	suggest: "YAML list of strings; tap one to send it",
	form: "YAML {questions: [{name, label, type: single|multi|text, choices: [{value, label}]}]}",
	checklist: "YAML {items: [label, ...]}; check all that apply",
	review: "YAML {items: [{name, label, body}]}; comment on each item",
} satisfies Record<Blocks[number], string>;

export function checkBlocks(blocks: Blocks | undefined): void {
	if (blocks === undefined) return;
	if (
		!Array.isArray(blocks) ||
		blocks.some(
			(kind) => typeof kind !== "string" || !Object.hasOwn(BLOCK_HINTS, kind),
		)
	)
		throw new Error(
			`webChat: blocks must list pi-better-show kinds: ${Object.keys(BLOCK_HINTS).join(", ")}`,
		);
}

function defaultFormatting(blocks: Blocks): string {
	if (!blocks.length) return WEB_FORMATTING;
	return [
		WEB_FORMATTING,
		"This chat draws these pi-better-show blocks. Use the kind as the fence language unless noted. Answers to interactive blocks arrive as the person's next message, not during this turn.",
		...blocks.map((kind) => `- ${kind}: ${BLOCK_HINTS[kind]}`),
	].join("\n");
}

/**
 * The web conversations as a chat surface: what the host shows in a conversation goes to every
 * open connection of its person, as JSON frames. A reply is sent whole, in markdown, with its
 * files inline.
 */
export class WebSurface implements ChatSurface {
	readonly surface: string;
	readonly label = "the web chat";
	readonly supportsFiles = true;
	readonly formatting: string | undefined;
	readonly blocks: Blocks;
	readonly #options: WebSurfaceOptions;
	#deliver: ((message: InboundMessage) => void) | undefined;

	constructor(options: WebSurfaceOptions) {
		this.surface = options.surface;
		this.blocks = [...new Set(options.blocks)];
		this.formatting =
			options.formatting === false
				? undefined
				: (options.formatting ?? defaultFormatting(this.blocks));
		this.#options = options;
	}

	/** Preserve the blocks the client draws, and render the rest as text without splitting it. */
	readable(text: string): string {
		return textFor(this, text);
	}

	/** Replay replies as they appear live. A preview can cut a block before its closing fence. */
	async transcript(
		runtime: AgentRuntime,
		channel: ChannelKey,
		limit: number,
	): Promise<TranscriptEntry[]> {
		const entries = await runtime.recentTranscript(channel, limit, {
			fullReplies: this.blocks.length > 0,
		});
		return entries.map((entry) =>
			entry.role === "assistant"
				? { ...entry, text: this.readable(entry.text) }
				: entry,
		);
	}

	async start(deliver: (message: InboundMessage) => void): Promise<void> {
		this.#deliver = deliver;
	}

	async stop(): Promise<void> {
		this.#deliver = undefined;
	}

	/** Hands a person's message to the host; throws before the host started the surface. */
	deliver(message: InboundMessage): void {
		if (!this.#deliver)
			throw new PluginError(
				"the web chat surface has not started; messages are taken once the host runs",
			);
		this.#deliver(message);
	}

	/** The conversation id of a channel this surface serves. */
	conversationOf(channel: ChannelKey): string {
		const { surface, id } = parseChannelKey(channel);
		if (surface !== this.surface)
			throw new PluginError(`${channel} is not a ${this.surface} conversation`);
		return id;
	}

	#to(channel: ChannelKey): { principal: string; conversation: string } {
		const conversation = this.conversationOf(channel);
		const principal = this.#options.principalOf(conversation);
		if (!principal)
			throw new PluginError(
				`no one is known to own ${channel}; a web conversation is known once its person writes in it`,
			);
		return { principal, conversation };
	}

	async sendReply(channel: ChannelKey, reply: OutboundReply): Promise<void> {
		const { principal, conversation } = this.#to(channel);
		this.#options.send(principal, {
			type: "reply",
			conversation,
			text: reply.chunks.join("\n"),
			...(reply.thinking ? { thinking: reply.thinking } : {}),
			...(reply.files?.length
				? {
						files: reply.files.map((file) => ({
							name: file.name,
							data: Buffer.from(file.data).toString("base64"),
						})),
					}
				: {}),
		});
	}

	/** A pair of frames: `on` now, and the returned function sends `off` once. */
	#toggle(channel: ChannelKey, type: "typing" | "stoppable"): () => void {
		const { principal, conversation } = this.#to(channel);
		this.#options.send(principal, { type, conversation, on: true });
		let on = true;
		return () => {
			if (!on) return;
			on = false;
			this.#options.send(principal, { type, conversation, on: false });
		};
	}

	startTyping(channel: ChannelKey): () => void {
		return this.#toggle(channel, "typing");
	}

	showStop(channel: ChannelKey): () => void {
		return this.#toggle(channel, "stoppable");
	}

	/**
	 * Prompts for the conversation's own person only; a turn for anyone else asks nothing here.
	 * Its owners are not on the web chat, so a prompt above the person's tier goes to no one,
	 * whatever the scope escalates to.
	 */
	prompts(channel: ChannelKey, scope?: PromptScope): Prompts | undefined {
		if (!scope) return undefined;
		const { principal, conversation } = this.#to(channel);
		if (scope.principalId !== principal) return undefined;
		return this.#options.prompts.prompts(conversation, scope);
	}

	progress(channel: ChannelKey, event: TurnProgress): void {
		const { principal, conversation } = this.#to(channel);
		this.#options.send(principal, { type: "progress", conversation, event });
	}
}
