import type { AgentInbox, ChannelKey } from "pi-roundtable";

const DAY = 24 * 60 * 60_000;
const DUPLICATE_WINDOW = 10 * 60_000;
const DAILY_LIMIT = 20;

/** The host owns the target and wording. The worker supplies only summary and details. */
export interface SandboxReportOptions {
	inbox: AgentInbox;
	target: string;
	from(context: {
		channel: ChannelKey;
		profile: string;
		author: { name: string };
	}): string;
	visible(report: {
		channel: ChannelKey;
		profile: string;
		author: { name: string };
		summary: string;
		details: string;
	}): string;
	guidance: string;
	sent: string;
	duplicate: string;
	limit: string;
	now?: () => number;
}

interface Reservation {
	body: string;
	/** Absent until the visible post succeeds. Pending posts occupy slots but are not successes. */
	sentAt?: number;
}

/** One per host tool set, shared by the Pi brokers for every profile and channel. */
export class SandboxReports {
	readonly #channels = new Map<ChannelKey, Set<Reservation>>();
	readonly #now: () => number;
	constructor(private readonly options: SandboxReportOptions) {
		this.#now = options.now ?? Date.now;
	}

	/** Call after the host admits the author. Returning a receipt never waits for the agent's reply. */
	async report(
		channel: ChannelKey,
		profile: string,
		author: { name: string },
		input: Record<string, unknown>,
	): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
		if (typeof input.summary !== "string" || !input.summary.trim())
			return { ok: false, error: "summary is required" };
		if (typeof input.details !== "string" || !input.details.trim())
			return { ok: false, error: "details is required" };
		const summary = input.summary.trim().replace(/\s+/g, " ").slice(0, 200);
		const details = input.details.trim().slice(0, 4000);
		const body = `${summary}\n${details.replace(/\r\n?/g, "\n")}`;
		const now = this.#now();
		const recent = this.#recent(channel, now);
		const options = this.options;
		for (const item of recent) {
			if (item.body !== body) continue;
			if (item.sentAt === undefined)
				return {
					ok: false,
					error:
						"An identical report is still in progress. Delivery is not confirmed.",
				};
			if (now - item.sentAt < DUPLICATE_WINDOW)
				return { ok: true, text: options.duplicate };
		}
		if (recent.size >= DAILY_LIMIT) return { ok: false, error: options.limit };
		const reservation: Reservation = { body };
		recent.add(reservation);
		try {
			const context = { channel, profile, author };
			const receipt = await options.inbox.deliver(options.target, {
				kind: "report",
				from: options.from(context),
				visible: options.visible({ ...context, summary, details }),
				guidance: options.guidance,
				text: `Summary: ${summary}\n\n${details}`,
			});
			if (receipt.status === "refused")
				return { ok: false, error: receipt.message };
			reservation.sentAt = this.#now();
			return { ok: true, text: options.sent };
		} catch (error) {
			return {
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			};
		} finally {
			if (reservation.sentAt === undefined) recent.delete(reservation);
			if (!recent.size) this.#channels.delete(channel);
		}
	}

	#recent(channel: ChannelKey, now: number): Set<Reservation> {
		for (const [key, items] of this.#channels) {
			for (const item of items) {
				if (item.sentAt !== undefined && now - item.sentAt >= DAY)
					items.delete(item);
			}
			if (!items.size) this.#channels.delete(key);
		}
		const recent = this.#channels.get(channel) ?? new Set<Reservation>();
		this.#channels.set(channel, recent);
		return recent;
	}
}
