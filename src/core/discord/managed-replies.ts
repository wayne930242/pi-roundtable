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
interface View {
	input: Firing;
	refs: readonly ManagedRef[];
	message: Reply;
	shown?: Shown;
	last?: string;
	pending: Promise<void>;
	revision: number;
}
const prefix = "roundtable:dm:";
const token = () => prefix + crypto.randomUUID();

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
		const views = [...this.#views.values()];
		this.#views.clear();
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
		const shown = view?.shown;
		const service = this.#service;
		await interaction.deferUpdate();
		if (
			!service ||
			!view ||
			!shown ||
			view.shown?.id !== shown.id ||
			this.#views.get(message.id) !== view ||
			guildId !== null ||
			user.bot ||
			user.id !== this.#owner ||
			`discord:${channelId}` !== view.input.channel
		)
			return true;
		const { id, page } = shown;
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
	#refresh(view: View, desired?: Page) {
		const revision = ++view.revision;
		const current = () =>
			this.#views.get(view.message.id) === view && view.revision === revision;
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
					const card = await this.#service?.read(admission, key.ref);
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
					const target =
						card?.target ??
						(!card
							? (await this.#service?.control(admission, key))?.target
							: undefined);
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
				const pages = view.refs.flatMap((key) => parts.get(key) ?? []);
				const i = wanted
					? pages.findIndex(
							(p) => p.key === wanted.key && p.part === wanted.part,
						)
					: 0;
				const page = pages[i];
				const live = pages.some((p) => p.card?.phase === "open" || p.target);
				if (!page) {
					if (view.shown)
						await view.message.edit({ components: [], embeds: [] });
					this.#views.delete(view.message.id);
					return;
				}
				// Stop remains valid across approval and unrelated invalidations, but never on another key.
				const old = view.shown;
				const shown: Shown = {
					id:
						old && old.page.key === page.key && old.page.part === page.part
							? old.id
							: token(),
					page,
					previous: pages[i - 1],
					next: pages[i + 1],
				};
				const body = render(shown, i, pages.length, live);
				if (!current()) return;
				const fingerprint = JSON.stringify(body);
				if (view.last !== fingerprint) await view.message.edit(body);
				view.last = fingerprint;
				view.shown = shown;
				if (!live) this.#views.delete(view.message.id);
			})
			.catch(() => {
				// Never retry delivery as a fresh post, even on an ambiguous edit.
				this.#views.delete(view.message.id);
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
