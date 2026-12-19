import {
	ButtonStyle,
	ComponentType,
	type Interaction,
	type Message,
} from "discord.js";
import type { SurfaceApprovalInput } from "../contract/surface.ts";
import type { ChannelKey, OutboundReply } from "../domain/conversation.ts";
import { messages } from "../i18n/index.ts";
import type {
	ManagedAdmission,
	ManagedApprovals,
	ManagedCard,
	ManagedRef,
} from "../plugin-api/managed-approvals.ts";
import type { InteractionModule } from "./interaction-module.ts";

type Firing = Extract<SurfaceApprovalInput, { kind: "schedule" }>;
type Admit = (input: Firing, key: ManagedRef) => ManagedAdmission;
type Reply = Pick<Message, "id" | "edit">;
interface Page {
	key: ManagedRef;
	card?: ManagedCard;
	target?: string;
	text: string;
	part: number;
	total: number;
}
interface Shown {
	id: string;
	page: Page;
	previous?: Page;
	next?: Page;
}
interface Recovery {
	timer?: ReturnType<typeof setTimeout>;
}
interface View {
	input: Firing;
	refs: readonly ManagedRef[];
	message: Reply;
	shown?: Shown;
	last?: string;
	recovery?: Recovery;
	pending: Promise<void>;
	revision: number;
}
const prefix = "roundtable:dm:";
const token = () => prefix + crypto.randomUUID();
const clearReply = () => ({
	components: [],
	embeds: [],
	allowedMentions: { parse: [] },
});
function cancelRecovery(view: View) {
	clearTimeout(view.recovery?.timer);
	view.recovery = undefined;
}

/** All controls live on the existing reply. Even navigation is bound to a
 * particular render: an old button never applies to a replacement page. */
export class PrivateReplies implements InteractionModule {
	readonly #owner: string;
	readonly #admit: Admit;
	readonly #original = new WeakMap<readonly ManagedRef[], Firing>();
	readonly #views = new Map<string, View>();
	#service?: ManagedApprovals;
	#unwatch?: () => void;
	constructor(owner: string, admit: Admit) {
		this.#owner = owner;
		this.#admit = admit;
	}
	commands() {
		return [];
	}
	connect(service: ManagedApprovals) {
		this.#service = service;
		this.#unwatch = service.watch(() => {
			for (const view of this.#views.values()) void this.#refresh(view);
		});
	}
	async close() {
		this.#unwatch?.();
		this.#service = undefined;
		const views = [...this.#views.values()];
		this.#views.clear();
		for (const view of views) cancelRecovery(view);
		await Promise.all(views.map((v) => v.pending));
	}
	handoff(input: Firing, keys: readonly ManagedRef[]) {
		if (!keys.length) return;
		const refs = Object.freeze(
			keys.map(({ ref, generation }) => Object.freeze({ ref, generation })),
		);
		this.#original.set(refs, input);
		return refs;
	}
	take(channel: ChannelKey, reply: OutboundReply) {
		const refs = reply.scheduledApprovals;
		if (!refs) return;
		const input = this.#original.get(refs);
		this.#original.delete(refs);
		if (
			!input ||
			channel !== input.channel ||
			!reply.chunks.length ||
			reply.author ||
			reply.intercom ||
			reply.failed
		)
			return;
		return async (message: Reply) => {
			if (!this.#service) return;
			const view: View = {
				input,
				refs,
				message,
				pending: Promise.resolve(),
				revision: 0,
			};
			this.#views.set(message.id, view);
			await this.#refresh(view);
		};
	}
	async handle(interaction: Interaction) {
		if (!interaction.isButton() || !interaction.customId.startsWith(prefix))
			return false;
		const { customId, message, channelId, guildId, user } = interaction;
		const view = this.#views.get(message.id);
		const id = view?.shown?.id;
		const service = this.#service;
		await interaction.deferUpdate();
		if (
			!service ||
			!view ||
			!id ||
			!customId.startsWith(`${id}:`) ||
			view.shown?.id !== id ||
			this.#views.get(message.id) !== view ||
			guildId !== null ||
			user.bot ||
			user.id !== this.#owner ||
			`discord:${channelId}` !== view.input.channel
		)
			return true;
		// An in-flight edit may already have replaced this page on Discord.
		// After a lookup fault, prove the display again before accepting a press.
		let checked = false;
		for (;;) {
			const pending = view.pending;
			await pending;
			if (view.shown?.id !== id || this.#views.get(message.id) !== view)
				return true;
			if (pending !== view.pending) continue;
			if (!view.recovery) break;
			if (checked) return true;
			checked = true;
			await this.#refresh(view);
		}
		const shown = view.shown;
		const { page } = shown;
		if (customId === `${id}:previous` || customId === `${id}:next`) {
			const next = customId === `${id}:previous` ? shown.previous : shown.next;
			if (next) await this.#refresh(view, next);
			return true;
		}
		const admission = this.#admit(view.input, page.key);
		const request = { ...page.key, requestId: crypto.randomUUID() };
		try {
			if (customId === `${id}:stop` && page.target) {
				await service.stop(admission, { ...request, target: page.target });
			} else if (
				page.card?.phase === "open" &&
				page.part === page.total - 1 &&
				(customId === `${id}:approve` || customId === `${id}:decline`)
			) {
				await service.decide(admission, {
					...request,
					choice: customId === `${id}:approve` ? "approve" : "decline",
				});
			}
		} finally {
			await this.#refresh(view);
		}
		return true;
	}
	#recover(view: View) {
		if (!view.shown) return false;
		if (view.recovery?.timer) return true;
		// The last invalidation may itself have been terminal. Re-read once
		// after the outage, then at most until the last known card expires.
		// A Stop-only projection has no expiry, so gets just the first retry.
		const delay = view.recovery
			? (view.shown.page.card?.expiresAt ?? 0) - Date.now()
			: 5_000;
		if (delay <= 0) return false;
		const recovery: Recovery = {};
		view.recovery = recovery;
		recovery.timer = setTimeout(() => {
			recovery.timer = undefined;
			void view.pending.then(() => {
				if (view.recovery === recovery) void this.#refresh(view);
			});
		}, delay);
		recovery.timer.unref?.();
		return true;
	}
	#refresh(view: View, desired?: Page) {
		const revision = ++view.revision;
		let editing = false;
		const bound = () => this.#views.get(view.message.id) === view;
		const current = () => bound() && view.revision === revision;
		const retire = () => {
			cancelRecovery(view);
			if (bound()) this.#views.delete(view.message.id);
		};
		view.pending = view.pending
			.then(async () => {
				if (!current()) return;
				const wanted = desired ?? view.shown?.page;
				// Read the visible card last so no sibling lookup can outlive its authorization.
				const focus = wanted?.key ?? view.refs[0];
				const order = view.refs.filter((key) => key !== focus);
				if (focus) order.push(focus);
				const parts = new Map<ManagedRef, Page[]>();
				for (const key of order) {
					const admission = this.#admit(view.input, key);
					let card: ManagedCard | undefined;
					let target: string | undefined;
					try {
						card = await this.#service?.read(admission, key.ref);
						if (!current()) return;
						if (!admission.current()) {
							parts.clear();
							break;
						}
						if (
							card &&
							(card.generation !== key.generation || card.ref !== key.ref)
						)
							continue;
						target = card
							? card.target
							: (await this.#service?.control(admission, key))?.target;
					} catch {
						if (!current()) return;
						if (admission.current() && this.#recover(view)) return;
						parts.clear();
						break;
					}
					if (!current()) return;
					if (!admission.current()) {
						parts.clear();
						break;
					}
					if (!card && !target) continue;
					if (!view.shown && card?.phase !== "open" && !target) continue;
					const text = card
						? [card.message, card.copy?.text].filter(Boolean).join("\n\n")
						: messages().stopLabel;
					const chunks = text.match(/[\s\S]{1,1900}/gu) ?? [text];
					parts.set(
						key,
						chunks.map((chunk, part) => ({
							key,
							card,
							target,
							text: chunk,
							part,
							total: chunks.length,
						})),
					);
				}
				if (!current()) return;
				cancelRecovery(view);
				const pages = view.refs.flatMap((key) => parts.get(key) ?? []);
				const i = wanted
					? pages.findIndex(
							(p) => p.key === wanted.key && p.part === wanted.part,
						)
					: 0;
				const page = pages[i];
				const live = pages.some((p) => p.card?.phase === "open" || p.target);
				if (!page) {
					if (view.shown) await view.message.edit(clearReply());
					retire();
					return;
				}
				// Stop remains valid across approval and unrelated invalidations, but never on another key.
				const old = view.shown;
				const shown: Shown = {
					id:
						old &&
						old.page.key === page.key &&
						old.page.part === page.part &&
						old.page.target === page.target
							? old.id
							: token(),
					page,
					previous: pages[i - 1],
					next: pages[i + 1],
				};
				const body = render(shown, i, pages.length, live);
				if (!current()) return;
				const fingerprint = JSON.stringify(body);
				if (view.last !== fingerprint) {
					editing = true;
					await view.message.edit(body);
				}
				// A queued revision must start from the page the edit actually put on screen.
				if (!bound()) return;
				view.last = fingerprint;
				view.shown = shown;
				if (!live) retire();
			})
			.catch(async () => {
				if (!bound()) return;
				if (!view.shown && !editing) return retire();
				// An edit may have reached Discord. Disarm both possible pages;
				// only try to clear this reply, never retry a post or an action.
				view.shown = undefined;
				try {
					await view.message.edit(clearReply());
				} catch {
					// The reply itself may no longer be editable.
				} finally {
					retire();
				}
			});
		return view.pending;
	}
}
function render(
	{ id, page, previous, next }: Shown,
	index: number,
	count: number,
	live: boolean,
) {
	const labels = messages();
	const { card, target, text } = page;
	const controls = [];
	const button = (
		action: string,
		label: string,
		style = ButtonStyle.Secondary,
	) => ({
		type: ComponentType.Button as const,
		custom_id: `${id}:${action}`,
		label,
		style,
	});
	if (previous && live) controls.push(button("previous", "←"));
	if (card?.phase === "open" && page.part === page.total - 1) {
		controls.push(button("approve", labels.cardRunLabel, ButtonStyle.Success));
		controls.push(
			button("decline", labels.cardCancelLabel, ButtonStyle.Danger),
		);
	}
	if (target) controls.push(button("stop", labels.stopLabel));
	if (next && live) controls.push(button("next", "→"));
	const outcome = card?.stoppedAt
		? labels.cardStopped
		: card?.decision?.choice === "approve"
			? labels.cardApproved
			: card?.decision?.choice === "decline"
				? labels.cardDeclined
				: card?.phase === "open"
					? labels.cardApprovalFooter
					: target
						? labels.stopLabel
						: labels.cardWithdrawn;
	return {
		embeds: [
			{
				description: text,
				footer: { text: `${index + 1}/${count} · ${outcome}` },
			},
		],
		components: controls.length
			? [{ type: ComponentType.ActionRow as const, components: controls }]
			: [],
		allowedMentions: { parse: [] },
	};
}
