export const MAX_BODY = 64 * 1024;
export const busy = () => new Response(null, { status: 503 });
const exceeded = (seconds = 1) =>
	new Response(null, {
		status: 429,
		headers: { "retry-after": String(seconds) },
	});

/** A bounded FIFO. The slot is handed straight to its next waiter. */
export class Slots {
	#active = 0;
	readonly #waiting = new Set<(ok: boolean) => void>();
	constructor(
		private readonly max: number,
		private readonly waiting = 32,
		private readonly waitMs = 5000,
		private readonly refuse = busy,
	) {}
	async run<T>(work: (waited: boolean) => Promise<T>): Promise<T | Response> {
		const waited = this.#active >= this.max;
		if (!waited) this.#active++;
		else {
			if (this.#waiting.size >= this.waiting) return this.refuse();
			const admitted = await new Promise<boolean>((resolve) => {
				const done = (ok: boolean) => {
					clearTimeout(timer);
					this.#waiting.delete(done);
					resolve(ok);
				};
				const timer = setTimeout(() => done(false), this.waitMs);
				this.#waiting.add(done);
			});
			if (!admitted) return this.refuse();
		}
		try {
			return await work(waited);
		} finally {
			const next = this.#waiting.values().next().value;
			if (next) next(true);
			else this.#active--;
		}
	}
}

/** True sliding minutes, not two bursts either side of the clock minute. */
function wait(times: number[], cap: number, now: number) {
	while (times.length && (times[0] ?? 0) <= now - 60_000) times.shift();
	return times.length < cap
		? 0
		: Math.ceil(((times[0] ?? now) + 60_000 - now) / 1000);
}

export function remember<T>(map: Map<string, T>, key: string, value: T) {
	if (map.size >= 1000) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) map.delete(oldest);
	}
	map.set(key, value);
}

interface Reading {
	slots: Slots;
	reads: number[];
	writes: number[];
}
export class GuestLimits {
	readonly requests = new Slots(8);
	readonly database = new Slots(3);
	/** Two admissions per guest, even when all twenty guests are uploading. */
	readonly bodies = new Slots(40, 0);
	readonly #google = new Slots(4, 0);
	readonly #codes: number[] = [];
	readonly #ips = new Map<string, number[]>();
	readonly #people = new Map<string, Reading>();
	google(ip: string, work: () => Promise<Response>) {
		return this.#google.run(async () => {
			const times = this.#ips.get(ip) ?? [];
			if (!this.#ips.has(ip)) remember(this.#ips, ip, times);
			const now = Date.now();
			const retry = Math.max(wait(times, 5, now), wait(this.#codes, 20, now));
			if (retry) return exceeded(retry);
			times.push(now);
			this.#codes.push(now);
			return work();
		});
	}
	guest(
		id: string,
		write: boolean,
		work: (waited: boolean) => Promise<Response>,
	) {
		let use = this.#people.get(id);
		if (!use) {
			use = { slots: new Slots(2, 8, 5000, exceeded), reads: [], writes: [] };
			remember(this.#people, id, use);
		}
		const times = write ? use.writes : use.reads;
		return use.slots.run(async (waited) => {
			const now = Date.now();
			if (wait(times, write ? 20 : 60, now)) return exceeded(60);
			times.push(now);
			return work(waited);
		});
	}
}

/** Buffer before entering a database slot. Cancel a stalled stream rather than merely stop waiting. */
export async function buffered(request: Request): Promise<Request | Response> {
	const tooLarge = () => new Response(null, { status: 413 });
	if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY)
		return tooLarge();
	if (!request.body) return request;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	let timeout = false;
	const cancel = () => {
		void reader.cancel().catch(() => undefined);
	};
	const timer = setTimeout(() => {
		timeout = true;
		cancel();
	}, 5000);
	try {
		for (;;) {
			const chunk = await reader.read();
			if (timeout) return new Response(null, { status: 408 });
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > MAX_BODY) {
				cancel();
				return tooLarge();
			}
			chunks.push(chunk.value);
		}
		return new Request(request.url, {
			method: request.method,
			headers: request.headers,
			signal: request.signal,
			body: Buffer.concat(chunks),
		});
	} finally {
		clearTimeout(timer);
		reader.releaseLock();
	}
}
