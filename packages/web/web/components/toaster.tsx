import { useEffect } from "react";
import type { RefusalCode } from "../../src/api-types.ts";
import { store, useSelector } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import { toast } from "../lib/toast.ts";
import { Notices } from "./notices.tsx";

/** What a refusal of the server says to the person. */
function refusalText(code: RefusalCode): string {
	switch (code) {
		case "bad_frame":
			return t("The app could not read that. Reload the page and try again.");
		case "unknown_room":
			return t("That room is gone.");
		case "read_only":
			return t("This room is read-only.");
		case "forbidden":
			return t("Only an owner can do that.");
		case "unknown_prompt":
			return t("That card is no longer open.");
		case "unknown_upload":
			return t("A file is no longer available. Attach it again.");
		case "empty":
			return t("Write a message or attach a file.");
		case "too_long":
			return t("That message is too long.");
		case "not_accepted":
			return t(
				"The message was not taken. Check the connection and try again.",
			);
		case "not_queued":
			return t("Its turn has already started, so it can no longer be changed.");
		case "answer_locked":
			return t(
				"An answer cannot be edited. Cancel it, then answer the block again.",
			);
		case "gated":
			return t("Finish setting up first.");
	}
}

/** Shows the notices, and turns a refusal the server sends into one. */
export function Toaster() {
	const refusal = useSelector((state) => state.refusal);
	useEffect(() => {
		if (!refusal) return;
		toast(refusalText(refusal), "danger");
		store.dispatch({ type: "refusal_dismissed" });
	}, [refusal]);
	return <Notices />;
}
