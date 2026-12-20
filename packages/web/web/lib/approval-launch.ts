import { validRef } from "./approval-book.ts";

export const locator = (value: unknown) =>
	typeof value === "string" && validRef(value) ? value : null;

/** A login redirect (including a password form POST) loses both query and fragment.
 * Remember only the opaque locator in this new tab, under this app mount. The actual
 * app still loads through its normal authenticated navigation. No card data in HTML. */
export function launchPage() {
	const nonce = crypto.randomUUID();
	return new Response(
		`<!doctype html><meta charset="utf-8"><title>Roundtable</title>
<script nonce="${nonce}">
try {
 const ref = location.hash.slice(1);
 sessionStorage.removeItem('rt-open:' + location.pathname);
 sessionStorage.setItem('rt-open:' + location.pathname, JSON.stringify({ref:ref.length === 36 ? ref : null, at:Date.now()}));
} finally { location.replace('./'); }
</script>`,
		{
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
				"Referrer-Policy": "no-referrer",
				"Cache-Control": "no-store",
			},
		},
	);
}

export const LAUNCH_LIFETIME = 300_000;
const keyFor = (base: URL) => `rt-open:${base.pathname}`;

export function clearLaunch(base: URL) {
	try {
		sessionStorage.removeItem(keyFor(base));
	} catch {
		// No storage across this login.
	}
}

/** A gated login can reload into a different account. Check that one handoff,
 * not the identity: the random locator salts each check independently. Neither
 * an account identifier nor a reusable fingerprint goes into storage. The
 * check grants nothing and never goes to the server. */
async function handoffCheck(
	key: string,
	ref: string | null,
	at: number,
	viewer: string,
) {
	const bytes = new TextEncoder().encode(
		JSON.stringify([key, ref, at, viewer]),
	);
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/** A second tap delivered to the gated app replaces, rather than queues behind, the cold tap. */
export function keepLaunch(base: URL, ref: string, at: number) {
	try {
		sessionStorage.setItem(keyFor(base), JSON.stringify({ ref, at }));
		return pendingLaunch(base);
	} catch {
		return;
	}
}

/** Opening the shell is not admission. Keep the original deadline and remove
 * only this launch, not a newer one in the same tab, on admission or rejection. */
export function pendingLaunch(base: URL) {
	const key = keyFor(base);
	try {
		let raw = sessionStorage.getItem(key);
		if (raw === null) return;
		const data = JSON.parse(raw);
		const at: unknown = data?.at;
		const ref = locator(data?.ref);
		const check: unknown = data?.check;
		if (
			typeof at !== "number" ||
			!Number.isSafeInteger(at) ||
			Date.now() < at ||
			Date.now() - at >= LAUNCH_LIFETIME ||
			(check !== undefined && (typeof check !== "string" || !check))
		) {
			clearLaunch(base);
			return;
		}
		const current = () => sessionStorage.getItem(key) === raw;
		const update = (check: string | null) => {
			const next = JSON.stringify({ ref, at, check });
			sessionStorage.setItem(key, next);
			raw = next;
		};
		return {
			ref,
			at,
			bound: check !== undefined,
			consume() {
				try {
					if (!current()) return false;
					sessionStorage.removeItem(key);
					return true;
				} catch {
					return false;
				}
			},
			async bind(viewer: string) {
				if (!current()) return false;
				if (check !== undefined)
					return check === (await handoffCheck(key, ref, at, viewer));
				// If the document dies before the check completes, never resume unbound.
				update(null);
				const proof = await handoffCheck(key, ref, at, viewer);
				if (!current()) return false;
				update(proof);
				return true;
			},
		};
	} catch {
		clearLaunch(base);
		return;
	}
}
