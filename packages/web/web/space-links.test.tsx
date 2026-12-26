import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { MessageMarkdown } from "./components/message-markdown.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { currentRoute, hrefFor, setRouting, useRoute } from "./lib/router.ts";
import { uuid } from "./space/space-fixture.ts";

let page: TestPage;
beforeAll(async () => {
	page = await openPage();
});
afterEach(async () => {
	await page.render(null);
	setRouting(undefined);
	window.history.replaceState(null, "", "/");
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});

function Report({ link }: { link: string }) {
	const route = useRoute();
	return (
		<>
			<MessageMarkdown source={`[Open it](${link})`} />
			<output>{route.key}</output>
		</>
	);
}

for (const path of [false, true])
	for (const key of [uuid(1), `new:${uuid(2)}`]) {
		test(`the knight's ${key.startsWith("new:") ? "draft" : "Space"} link opens in the same ${path ? "path" : "hash"} app`, async () => {
			setRouting(path ? "/app" : undefined, "", true);
			window.history.replaceState(null, "", "/app/");
			const link = `${window.location.origin}/app/${path ? "" : "#/"}space/${key}`;
			await page.render(<Report link={link} />);
			const anchor = page.container.querySelector("a");
			expect(anchor?.target).toBe("");
			expect(anchor?.getAttribute("href")).toBe(hrefFor("space", key));
			await page.click(anchor);
			await page.act(() => Bun.sleep(15));
			expect(currentRoute()).toEqual({ pane: "space", key });
			expect(page.container.querySelector("output")?.textContent).toBe(key);
		});
	}

test("a Space address on another origin is still external", async () => {
	await page.render(
		<Report link={`https://example.test/#/space/${uuid(3)}`} />,
	);
	expect(page.container.querySelector("a")?.target).toBe("_blank");
});
