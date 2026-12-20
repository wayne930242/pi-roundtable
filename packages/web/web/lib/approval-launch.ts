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

/** Undefined: ordinary launch. Null: a targeted tap whose locator is no longer usable. */
export function takeLaunch(base: URL) {
	const key = `rt-open:${base.pathname}`;
	try {
		const stored = sessionStorage.getItem(key);
		if (!stored) return;
		sessionStorage.removeItem(key);
		const data = JSON.parse(stored);
		const age = Date.now() - data?.at;
		return typeof data?.at === "number" && age >= 0 && age < 300_000
			? locator(data.ref)
			: null;
	} catch {
		// A browser with storage disabled cannot carry a locator across a login.
		return;
	}
}
