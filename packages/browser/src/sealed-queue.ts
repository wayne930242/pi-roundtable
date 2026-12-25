import type { SealedJob } from "./sealed.ts";

interface Ticket {
	job: SealedJob;
	resolve(bytes: Uint8Array): void;
	reject(error: unknown): void;
	cancel(): void;
	waiting: boolean;
}

/** FIFO within an owner. Owners with work left rejoin at the back after every turn. */
export function sealedQueue(start: (job: SealedJob) => Promise<Uint8Array>) {
	const busy = new Set<string>();
	const lines = new Map<string, Ticket[]>();
	const ready = new Set<string>();

	function fill() {
		for (const owner of ready) {
			if (busy.size >= 2) break;
			ready.delete(owner);
			const ticket = lines.get(owner)?.shift();
			if (!ticket) continue;
			busy.add(owner);
			void run(owner, ticket);
		}
	}
	async function run(owner: string, ticket: Ticket) {
		const { job } = ticket;
		job.signal.removeEventListener("abort", ticket.cancel);
		try {
			if (ticket.waiting) job.onQueue?.(false);
			ticket.resolve(await start(job));
		} catch (error) {
			ticket.reject(error);
		} finally {
			busy.delete(owner);
			if (lines.get(owner)?.length) ready.add(owner);
			else lines.delete(owner);
			queueMicrotask(fill);
		}
	}
	return (job: SealedJob) =>
		new Promise<Uint8Array>((resolve, reject) => {
			job.signal.throwIfAborted();
			const owner = job.owner ?? "";
			const line = lines.get(owner) ?? [];
			const ticket: Ticket = {
				job,
				resolve,
				reject,
				waiting: false,
				cancel() {
					const at = line.indexOf(ticket);
					if (at < 0) return;
					line.splice(at, 1);
					if (!line.length && !busy.has(owner)) {
						lines.delete(owner);
						ready.delete(owner);
					}
					job.signal.removeEventListener("abort", ticket.cancel);
					reject(job.signal.reason);
				},
			};
			line.push(ticket);
			lines.set(owner, line);
			if (!busy.has(owner)) ready.add(owner);
			fill();
			if (!line.includes(ticket)) return;
			ticket.waiting = true;
			job.signal.addEventListener("abort", ticket.cancel, { once: true });
			try {
				job.onQueue?.(true);
			} catch (error) {
				reject(error);
				ticket.cancel();
			}
		});
}
