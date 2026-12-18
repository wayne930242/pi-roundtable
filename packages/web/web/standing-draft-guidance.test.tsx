import { afterEach, expect, test } from "bun:test";
import { loadBuiltInMessages, translate as t } from "./lib/messages.ts";
import {
	confirm,
	draftBoard,
	posts,
	proposal,
} from "./standing-draft-fixture.tsx";

const board = draftBoard();
afterEach(() => loadBuiltInMessages(undefined));
const notice =
	"The suggested knight was replaced by another knight with the same name. Choose a different knight.";
for (const locale of ["en", "zh-TW"]) {
	test(`${locale}: explain a proven replacement without discarding edits or retrying`, async () => {
		await loadBuiltInMessages(locale);
		await board.boot(proposal, 390, () =>
			posts.length === 1
				? Response.json(
						{
							error: "Invalid task request.",
							reason: "suggested-knight-replaced",
						},
						{ status: 400 },
					)
				: undefined,
		);
		await board.fill("document", "Keep my edits");
		await board.click(t(confirm));
		if (locale === "zh-TW") expect(t(notice)).not.toBe(notice);
		expect(board.page.container.textContent).toContain(t(notice));
		expect(board.field("document").value).toBe("Keep my edits");
		expect(board.field("assignee").value).toBe("proof");
		expect(posts).toHaveLength(1);
		await board.fill("assignee", "scribe");
		await board.click(t(confirm));
		expect(posts).toHaveLength(2);
		expect(posts[1]?.body).toMatchObject({
			assignee: "scribe",
			document: "Keep my edits",
		});
	});
}
test("an ordinary invalid confirmation does not imply a replacement", async () => {
	await board.boot(proposal, 1440, () =>
		Response.json({ error: "Invalid task request." }, { status: 400 }),
	);
	await board.click(confirm);
	expect(board.page.container.textContent).toContain(
		"Check the document, knight and schedule dates and times.",
	);
});
