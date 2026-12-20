import type {
	ChannelKey,
	ManagedCall,
	ManagedRef,
	ManagedSource,
} from "pi-roundtable";
import type { PromptFrame, PromptOutcome, ServerFrame } from "../api-types.ts";
import { keepCard } from "./desk-cards.ts";
import type { OwnerDeskOptions } from "./desk-types.ts";
import { boundedApproval } from "./frames.ts";

export interface NativeCard {
	readonly room: ChannelKey;
	readonly prompt: string;
	readonly key: ManagedRef;
}
interface Entry extends NativeCard {
	frame: PromptFrame;
	open: boolean;
	cancel(): void;
	visible(): boolean;
}

/** The native UUID is a presentation handle, never a decision. A committed
 * approval closes its display but keeps its exact Stop handle until retirement. */
export class ManagedDesk {
	readonly #entries = new Map<string, Entry>();
	readonly #desk: OwnerDeskOptions;
	constructor(
		desk: OwnerDeskOptions,
		private readonly visible: (call: ManagedCall) => boolean,
	) {
		this.#desk = desk;
	}
	get(prompt: string, stop = false): NativeCard | undefined {
		const entry = this.#entries.get(prompt);
		if (entry && (entry.open || stop)) return entry;
	}
	view(prompt: string, key: ManagedRef) {
		const entry = this.#entries.get(prompt);
		if (
			entry?.open &&
			entry.key.ref === key.ref &&
			entry.key.generation === key.generation &&
			entry.visible() &&
			entry.frame.kind === "approval"
		)
			return structuredClone(entry.frame);
	}
	openFrames() {
		const frames: { room: ChannelKey; frame: ServerFrame }[] = [];
		for (const { room, frame, open, visible } of this.#entries.values())
			if (open && visible())
				frames.push({
					room,
					frame: { type: "prompt", room, prompt: structuredClone(frame) },
				});
		return frames;
	}
	dispose() {
		for (const entry of this.#entries.values()) entry.cancel();
	}
	readonly grace: NonNullable<ManagedSource["grace"]> = async (
		call,
		signal,
		presentation,
	) => {
		if (!presentation) throw new Error("Missing managed card details");
		const {
			approvers,
			title,
			message,
			details,
			speakerOnly,
			heldAt,
			expiresAt,
		} = presentation;
		const names = approvers?.length
			? await this.#desk.namesOf(approvers)
			: undefined;
		signal.throwIfAborted();
		const room = call.channel;
		const prompt = crypto.randomUUID();
		const frame: PromptFrame = {
			id: prompt,
			kind: "approval",
			title,
			message,
			at: new Date(heldAt).toISOString(),
			purpose: "action",
			approval: boundedApproval(details),
			...(speakerOnly && { speakerOnly: true }),
			...(names && { approvers: names }),
		};
		const visible = () =>
			!signal.aborted && Date.now() < expiresAt && this.visible(call);
		const withdrawal = new AbortController();
		let entry: Entry | undefined;
		const finish = (outcome: PromptOutcome, by?: string) => {
			if (!entry?.open) return;
			entry.open = false;
			const closedAt = new Date().toISOString();
			const ended = { outcome, closedAt, ...(by && { by }) };
			keepCard(this.#desk, { room, frame: entry.frame, ...ended });
			this.#desk.broadcast({ type: "prompt_closed", prompt, ...ended }, room);
		};
		return {
			prompt,
			expiresAt,
			withdraw: withdrawal.signal,
			published: (key) => {
				if (!visible())
					throw new Error("Web approval no longer has a current source");
				entry = {
					visible,
					room,
					prompt,
					key: Object.freeze({ ...key }),
					frame,
					open: true,
					cancel: () => withdrawal.abort(),
				};
				this.#entries.set(prompt, entry);
				this.#desk.broadcast(
					{ type: "prompt", room, prompt: structuredClone(frame) },
					room,
				);
				try {
					this.#desk.opened?.(room, frame);
				} catch (error) {
					this.#desk.logger.warn(
						{ room, err: error },
						"a managed card's listener failed",
					);
				}
			},
			decided: (choice, by) =>
				finish(choice === "approve" ? "approved" : "declined", by),
			close: () => {
				this.#entries.delete(prompt);
				finish(
					Date.now() >= expiresAt
						? "expired"
						: signal.aborted
							? "withdrawn"
							: "cancelled",
				);
			},
		};
	};
}
