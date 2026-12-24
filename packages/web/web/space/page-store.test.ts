// The renderer writes through this store, and a page may change nothing but what stands under `/ui`.
import { expect, test } from "bun:test";
import { health, healthHost } from "../../src/space/example/health.ts";
import { sampleAnswers } from "../../src/space/sample.ts";
import { PageStore } from "./page-store.ts";

const filled = () => {
	const store = new PageStore();
	store.take(health, sampleAnswers(health, healthHost), true);
	return store;
};

test("nothing but a name under /ui can be written, and only with a plain value", () => {
	const store = filled();
	const before = store.getSnapshot();
	let told = 0;
	store.subscribe(() => {
		told += 1;
	});
	for (const path of [
		"/data/bp_last/text",
		"/data",
		"/me/owner",
		"/shown/x",
		"/ui",
		"/ui/a/b",
		"/ui/__proto__",
		"/ui/A",
		"ui/a",
		"",
	])
		store.set(path, "mine");
	store.update({ "/ui/a": { deep: true }, "/ui/b": null, "/me/owner": false });
	expect(store.getSnapshot()).toBe(before);
	expect(told).toBe(0);
	store.set("/ui/kind", "all");
	expect(store.get("/ui/kind")).toBe("all");
	expect(store.get("/me/owner")).toBe(true);
	expect(store.getSnapshot()).not.toBe(before);
	expect(told).toBe(1);
	store.set("/ui/kind", "all");
	expect(told).toBe(1);
});

test("a new answer leaves what he chose on the page", () => {
	const store = filled();
	store.set("/ui/kind", "all");
	store.take(health, {}, false);
	expect(store.ui).toEqual({ kind: "all" });
	expect(store.get("/data/bp_last/text")).toBeUndefined();
	expect(store.get("/constructor")).toBeUndefined();
	expect(store.get("/me/owner")).toBe(false);
});
