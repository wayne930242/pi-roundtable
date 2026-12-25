/** A second, Google-only sign-in, at the root of a dedicated HTTPS host. */
export interface SpaceGuestOptions {
	/** Host and optional port, without scheme or path. */
	hostname: string;
	/** Name on the public sign-in page. */
	ownerName: string;
	/** All owner addresses, including any not linked through Google. */
	owners: readonly string[];
	/** Additional Google subjects to refuse, besides every Google link to an owner. */
	ownerSubs?: readonly string[];
	clientId: string;
	clientSecret: string;
	/** Name of a dedicated Unix socket listener in the host. */
	listener: string;
	/** Private key filename under the web data directory; default guest.key. */
	keyFile?: string;
}
