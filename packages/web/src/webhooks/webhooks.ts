import {
	type AgentDirectory,
	agentRoomKey,
	type InboundMessage,
	isHelper,
	type Logger,
	type TaskLedger,
} from "pi-roundtable";
import type { RoomMessage } from "../api-types.ts";
import { coreMessageId } from "../app/queued-delivery.ts";
import { type NewRoomMessage, RoomLog } from "../app/room-log.ts";
import type { AppSurface } from "../app/surface.ts";
import { readLimited } from "../request-body.ts";
import { postOf } from "./post-body.ts";
import {
	type EntryReader,
	type EntrySetting,
	type StoredWebhook,
	viewOf,
	WebhookGone,
	type WebhookStore,
} from "./store.ts";
import {
	type CreatedWebhookView,
	MAX_EXPIRING_WEBHOOKS,
	MAX_LASTING_WEBHOOKS,
	MAX_WEBHOOK_MINUTES,
	MAX_WEBHOOK_NAME,
	type WebhookOverviewView,
	type WebhookView,
} from "./types.ts";

/** The largest body a webhook post may have. */
export const MAX_POST_BYTES = 16 * 1024;
/** Posts one webhook may make in a minute. */
export const POSTS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;

/** A request about webhooks that cannot be done, with the English reason; its `status` is the HTTP one. */
export class WebhookError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

export interface WebhooksOptions {
	store: WebhookStore;
	incoming?: TaskLedger["incoming"];
	entryHooks?: TaskLedger["entryHooks"];
	directory: Pick<AgentDirectory, "agent" | "isFixedEntry">;
	/** The app's surface: where a post is shown and handed to the host. */
	surface: {
		publish(row: NewRoomMessage): Promise<RoomMessage>;
		deliver(message: InboundMessage): void;
		resumed?: AppSurface["resumed"];
		readonly started?: boolean;
	};
	/** The key prefix of the rooms, such as `app`. */
	surfaceName: string;
	/** The public origin and mount a webhook's URL starts with, such as `https://hooks.example.com/app`. */
	base: string;
	now?: () => number;
	logger: Logger;
}

const notFound = () =>
	new Response("Not found", {
		status: 404,
		headers: { "cache-control": "no-store" },
	});
const status = (code: number, text: string) =>
	new Response(text, {
		status: code,
		headers: { "cache-control": "no-store" },
	});

/**
 * The incoming webhooks of the agent rooms: a post to a webhook's URL shows in its agent's room
 * as an `integration` message and starts the agent's report turn, as a Discord webhook's post in
 * its channel does. Only a permanent knight that is active has webhooks that answer.
 */
export class Webhooks {
	readonly #options: WebhooksOptions;
	/** The times of each webhook's recent posts, for the rate limit. */
	readonly #recent = new Map<string, number[]>();

	constructor(options: WebhooksOptions) {
		this.#options = options;
	}

	#now(): number {
		return this.#options.now?.() ?? Date.now();
	}

	/** Whether the name is a permanent knight's that is active, which alone has webhooks. */
	permanent(agent: string): boolean {
		const found = this.#options.directory.agent(agent);
		return found?.status === "active" && !isHelper(found);
	}

	/** The URL a webhook is posted to; only its maker sees it, once. */
	urlOf(id: string, token: string): string {
		return `${this.#options.base}/hooks/${id}/${token}`;
	}

	configurable(agent: string): boolean {
		return (
			!!this.#options.entryHooks &&
			this.#options.directory.isFixedEntry?.(agent) === true
		);
	}

	configure(agent: string, id: string, setting: EntrySetting): Promise<void> {
		return this.#options.store.configure(agent, id, setting);
	}

	reconcile() {
		return this.#options.store.reconcile(this.#options.entryHooks);
	}

	async #view(hook: StoredWebhook, viewer?: EntryReader): Promise<WebhookView> {
		const view = viewOf(hook);
		if (!viewer) return view;
		const { store, entryHooks } = this.#options;
		const recipient = await store.recipient(hook, entryHooks, viewer);
		if (this.configurable(hook.agent)) {
			view.createTask = !!recipient;
			if (recipient) view.taskRecipient = recipient;
		}
		return view;
	}

	async list(agent: string, viewer?: EntryReader): Promise<WebhookView[]> {
		const hooks = await this.#options.store.list(agent);
		return Promise.all(hooks.map((hook) => this.#view(hook, viewer)));
	}

	/** The live webhooks of every active permanent knight, by knight and then the oldest first. */
	async listAll(viewer?: EntryReader): Promise<WebhookOverviewView[]> {
		const hooks = await this.#options.store.listAll();
		return Promise.all(
			hooks
				.filter((hook) => this.permanent(hook.agent))
				.map(async (hook) => ({
					agent: hook.agent,
					agentDisplayName:
						this.#options.directory.agent(hook.agent)?.displayName ??
						hook.agent,
					...(await this.#view(hook, viewer)),
				})),
		);
	}

	/** Makes a webhook of the agent's room; throws WebhookError for a name, expiry or count it refuses. */
	async create(
		agent: string,
		given: { name: unknown; expiresInMinutes?: unknown; once?: unknown },
		createdBy: string,
		setting?: EntrySetting,
	): Promise<CreatedWebhookView> {
		const name = typeof given.name === "string" ? given.name.trim() : "";
		if (
			!name ||
			name.length > MAX_WEBHOOK_NAME ||
			name.includes("\0") ||
			!name.isWellFormed()
		)
			throw new WebhookError(
				400,
				"A webhook needs a name of 1 to 80 characters.",
			);
		const minutes = given.expiresInMinutes;
		if (
			minutes !== undefined &&
			minutes !== null &&
			(typeof minutes !== "number" ||
				!Number.isInteger(minutes) ||
				minutes < 1 ||
				minutes > MAX_WEBHOOK_MINUTES)
		)
			throw new WebhookError(
				400,
				"A webhook expires after 1 minute to 7 days, in whole minutes.",
			);
		if (given.once !== undefined && typeof given.once !== "boolean")
			throw new WebhookError(400, "once must be true or false.");
		const expiring = typeof minutes === "number";
		const live = await this.#options.store.list(agent);
		const same = live.filter(
			(hook) => (hook.expiresAt !== undefined) === expiring,
		);
		if (expiring && same.length >= MAX_EXPIRING_WEBHOOKS)
			throw new WebhookError(
				409,
				"This knight already has 20 expiring webhooks. Revoke one first.",
			);
		if (!expiring && same.length >= MAX_LASTING_WEBHOOKS)
			throw new WebhookError(
				409,
				"This knight already has 10 webhooks that never expire. Revoke one first.",
			);
		const { hook, token } = await this.#options.store.create(
			{
				agent,
				name,
				createdBy,
				...(expiring
					? { expiresAt: new Date(this.#now() + minutes * MINUTE_MS) }
					: {}),
				once: given.once === true,
			},
			setting,
		);
		const webhook = viewOf(hook);
		if (this.configurable(agent)) webhook.createTask = !!hook.target;
		return { webhook, url: this.urlOf(hook.id, token) };
	}

	revoke(agent: string, id: string): Promise<boolean> {
		return this.#options.store.revoke(agent, id);
	}

	/**
	 * Answers `hooks/<id>/<token>` below the mount, which needs no session: the token is the
	 * credential. Every webhook that does not answer, for whatever reason, gets the same 404.
	 */
	async post(request: Request, rest: string): Promise<Response> {
		if (request.method !== "POST") return status(405, "Method not allowed");
		if (rest.startsWith("hooks/tasks/")) return this.#task(request, rest);
		const [, id, token, ...more] = rest.split("/");
		if (!id || !token || more.length > 0) return notFound();
		try {
			return await this.#room(request, id, token);
		} catch (error) {
			if (error instanceof WebhookGone) return notFound();
			this.#options.logger.warn("Room webhook receipt unavailable.");
			return status(503, "Unavailable");
		}
	}

	async #room(request: Request, id: string, token: string): Promise<Response> {
		const hook = await this.#options.store.verify(id, token);
		if (!hook || !this.permanent(hook.agent)) return notFound();
		if (!this.#allowed(hook.id))
			return status(429, "Too many posts; try again in a minute");
		const raw = await readLimited(request, MAX_POST_BYTES);
		if (!raw) return status(413, "The body is over 16 KB");
		let body: unknown;
		try {
			body = JSON.parse(raw.toString("utf8"));
		} catch {
			return status(400, "The body is not JSON");
		}
		const post = postOf(body);
		if (!post) return status(400, "The body is not a JSON object or array");
		const author = post.author ?? hook.name;
		if (author.includes("\0") || post.text.includes("\0"))
			return status(400, "Invalid webhook text");
		await this.#show(
			hook,
			token,
			post.text.toWellFormed(),
			author.toWellFormed(),
		);
		return new Response(null, { status: 204 });
	}

	/** Keep the full external record. Do not normalize it to a room author or
	 * interpolate credentials, payloads or database errors into HTTP failures. */
	async #task(request: Request, rest: string): Promise<Response> {
		const [, , id, token, ...more] = rest.split("/");
		if (!id || !token || more.length) return notFound();
		try {
			const accept = await this.#options.incoming?.(id, token);
			if (!accept) return notFound();
			if (!this.#allowed(`task:${id}`))
				return status(429, "Too many posts; try again in a minute");
			const raw = await readLimited(request, MAX_POST_BYTES);
			if (!raw) return status(413, "The body is over 16 KB");
			let payload: string;
			try {
				payload = new TextDecoder("utf-8", { fatal: true }).decode(raw);
				const data: unknown = JSON.parse(payload);
				if (!data || typeof data !== "object")
					return status(400, "The body is not a JSON object or array");
			} catch {
				return status(400, "The body is not JSON");
			}
			return (await accept(payload))
				? new Response(null, { status: 204 })
				: notFound();
		} catch {
			this.#options.logger.warn("Task webhook deposit unavailable.");
			return status(503, "Unavailable");
		}
	}

	/** Shows the post in the agent's room, and hands it to the host as a webhook's. */
	async #show(
		hook: StoredWebhook,
		token: string,
		text: string,
		author: string,
	): Promise<void> {
		const room = agentRoomKey(this.#options.surfaceName, hook.agent);
		const { surface, store, entryHooks } = this.#options;
		const row: NewRoomMessage = {
			room,
			kind: "integration",
			author,
			text,
			files: [],
		};
		const stored = await store.accept(
			hook,
			token,
			entryHooks,
			async (tx, recipient) => {
				if (!this.permanent(hook.agent)) throw new WebhookGone();
				if (surface.started === false || (recipient && !surface.resumed))
					throw new Error("The room surface is unavailable");
				await recipient?.file(hook.name, text);
				return surface.resumed ? new RoomLog(tx).append(row) : undefined;
			},
		);
		const shown = stored ?? (await surface.publish(row));
		// A socket or turn failure after commit cannot be retried as another deposit.
		try {
			if (stored) surface.resumed?.(room, stored);
		} catch {
			this.#options.logger.warn("Room webhook broadcast failed.");
		}
		try {
			// The turn names the webhook as its maker named it; the name a post gives itself is only shown.
			surface.deliver({
				channel: room,
				messageId: coreMessageId(shown.id),
				authorId: `webhook:${hook.id}`,
				authorName: hook.name,
				authorIsBot: true,
				integration: { id: hook.id, own: false },
				isDirect: false,
				mentionsBot: false,
				repliesToBot: false,
				text,
				attachments: [],
			});
		} catch {
			if (!stored) throw new Error("Room webhook delivery failed.");
			this.#options.logger.warn("Room webhook report failed.");
		}
	}

	/** Counts a post against the webhook's limit; false when it has made its posts this minute. */
	#allowed(id: string): boolean {
		const now = this.#now();
		// The limit's memory is kept small: a webhook quiet for a minute is forgotten.
		if (this.#recent.size > 256)
			for (const [key, times] of this.#recent)
				if (!times.some((at) => at > now - MINUTE_MS)) this.#recent.delete(key);
		const recent = (this.#recent.get(id) ?? []).filter(
			(at) => at > now - MINUTE_MS,
		);
		if (recent.length >= POSTS_PER_MINUTE) {
			this.#recent.set(id, recent);
			return false;
		}
		recent.push(now);
		this.#recent.set(id, recent);
		return true;
	}
}
