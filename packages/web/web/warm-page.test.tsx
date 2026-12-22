import { afterAll, beforeAll, expect, test } from "bun:test";
import { Suspense } from "react";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { warmPage } from "./lib/warm-page.ts";

let page: TestPage;
beforeAll(async () => {
	page = await openPage();
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});

const module = { default: () => <p>The page</p> };

test("a page fetched before it opens shows with no fallback in between", async () => {
	let waits = 0;
	const Wait = () => {
		waits++;
		return <p>Loading</p>;
	};
	const Page = warmPage(async () => module);
	Page.warm();
	await Bun.sleep(0);
	await page.render(
		<Suspense fallback={<Wait />}>
			<Page />
		</Suspense>,
	);
	expect(page.container.textContent).toBe("The page");
	expect(waits).toBe(0);
});

test("a page whose early fetch failed is fetched again when it opens", async () => {
	let tries = 0;
	const Page = warmPage(async () => {
		if (tries++ === 0) throw new Error("offline");
		return module;
	});
	Page.warm();
	await Bun.sleep(0);
	await page.render(
		<Suspense fallback={null}>
			<Page />
		</Suspense>,
	);
	expect(tries).toBe(2);
	expect(page.container.textContent).toBe("The page");
});
