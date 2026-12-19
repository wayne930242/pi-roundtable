import { identityOf } from "./actor-facts.ts";
import type {
	IdentityRef,
	LinkSource,
	NewPrincipal,
	PrincipalStore,
	Pronouns,
	RoleSource,
} from "./principal-store.ts";
import type { Tier } from "./speakers.ts";

/** How long a read of the store is reused; a change another process makes is seen after it. */
export const CACHE_MS = 30_000;

interface Login {
	principalId: string;
	identity: string;
	role: Tier | undefined;
}

/**
 * The store with its reads reused for `CACHE_MS`; any write through it drops them all, so this
 * process sees its own changes at once. Recording a principal as seen drops only theirs.
 */
export class CachingPrincipalStore implements PrincipalStore {
	readonly #store: PrincipalStore;
	readonly #now: () => number;
	readonly #reads = new Map<string, { at: number; value: Promise<unknown> }>();
	readonly #watches = new Set<Login>();

	constructor(store: PrincipalStore, now: () => number) {
		this.#store = store;
		this.#now = now;
	}

	#cached<T>(key: string, read: () => Promise<T>): Promise<T> {
		const now = this.#now();
		const hit = this.#reads.get(key);
		if (hit && now - hit.at < CACHE_MS) return hit.value as Promise<T>;
		const value = read();
		this.#reads.set(key, { at: now, value });
		value.catch(() => this.#reads.delete(key));
		return value;
	}

	/** Clearing the cache cannot recall a login a caller already holds. Keep only
	 * active checks, and invalidate them before the local write resolves. */
	watchRevocations(principalId: string, identity: string, role?: Tier) {
		const login = { principalId, identity, role };
		this.#watches.add(login);
		return Object.freeze({
			veto: () => !this.#watches.has(login),
			close: () => {
				this.#watches.delete(login);
			},
		});
	}

	async #write<T>(
		write: Promise<T>,
		revoked?: (login: Login, result: T) => boolean,
	): Promise<T> {
		try {
			const result = await write;
			if (revoked)
				for (const login of this.#watches)
					if (revoked(login, result)) this.#watches.delete(login);
			return result;
		} finally {
			this.#reads.clear();
		}
	}

	get(id: string) {
		return this.#cached(`p\0${id}`, () => this.#store.get(id));
	}
	list() {
		return this.#store.list();
	}
	identity(provider: string, subject: string) {
		return this.#cached(`i\0${provider}\0${subject}`, () =>
			this.#store.identity(provider, subject),
		);
	}
	identitiesOf(principalId: string) {
		return this.#store.identitiesOf(principalId);
	}
	rolesOf(principalId: string) {
		return this.#cached(`r\0${principalId}`, () =>
			this.#store.rolesOf(principalId),
		);
	}
	holders(role: Tier) {
		return this.#store.holders(role);
	}
	linksFrom(source: LinkSource) {
		return this.#store.linksFrom(source);
	}
	create(input: NewPrincipal) {
		return this.#write(this.#store.create(input));
	}
	update(
		id: string,
		change: { displayName?: string; pronouns?: Pronouns | null },
	) {
		return this.#write(this.#store.update(id, change));
	}
	link(principalId: string, identity: IdentityRef, source: LinkSource) {
		return this.#write(this.#store.link(principalId, identity, source));
	}
	claim(principalId: string, identity: IdentityRef, displayName?: string) {
		return this.#write(this.#store.claim(principalId, identity, displayName));
	}
	admit(identity: IdentityRef, displayName: string, id?: string) {
		return this.#write(this.#store.admit(identity, displayName, id));
	}
	unlink(provider: string, subject: string, source?: LinkSource) {
		const identity = identityOf({ provider, subject });
		return this.#write(
			this.#store.unlink(provider, subject, source),
			(login, removed) => removed && login.identity === identity,
		);
	}
	grant(principalId: string, role: Tier, source: RoleSource) {
		return this.#write(this.#store.grant(principalId, role, source));
	}
	revoke(principalId: string, role: Tier, source?: RoleSource) {
		return this.#write(
			this.#store.revoke(principalId, role, source),
			(login, removed) =>
				removed && login.principalId === principalId && login.role === role,
		);
	}
	disable(id: string) {
		return this.#write(
			this.#store.disable(id),
			(login) => login.principalId === id,
		);
	}
	enable(id: string) {
		return this.#write(this.#store.enable(id));
	}
	async touch(id: string, tier: Tier | null, at?: Date) {
		try {
			await this.#store.touch(id, tier, at);
		} finally {
			this.#reads.delete(`p\0${id}`);
		}
	}
}
