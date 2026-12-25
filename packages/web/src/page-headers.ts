/** What every answer of the console carries, unless it is stricter by itself. */
export const SECURITY_HEADERS = {
	"x-content-type-options": "nosniff",
	"referrer-policy": "same-origin",
};

/** What the page itself is served with; its policy also decides where a frame on it may go. */
export const PAGE_HEADERS = {
	"content-type": "text/html;charset=utf-8",
	"cache-control": "no-cache",
	"content-security-policy":
		"default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
