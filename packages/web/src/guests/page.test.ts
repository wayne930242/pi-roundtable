import { expect, test } from "bun:test";
import { guestPage } from "./page.ts";

test("a refused account stays readable behind email obfuscation without allowing a script", async () => {
	const page = guestPage("refused", "Ada", "tea&cake@example.org");
	expect(page.status).toBe(403);
	expect(page.headers.get("content-security-policy")).toContain(
		"script-src 'none'",
	);
	const html = await page.text();
	expect(html).toContain(
		'<p class="account"><!--email_off-->tea&amp;cake@example.org<!--/email_off--></p>',
	);
	expect(html).not.toContain("<script");
});
