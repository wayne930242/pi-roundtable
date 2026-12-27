import type { VaultUseState } from "../../src/vault/types.ts";
import { translate as t } from "./messages.ts";

export const reading = (method: string) =>
	method === "GET" || method === "HEAD";
export function resultLabel(state: VaultUseState, why?: string | null) {
	switch (state) {
		case "waiting":
			return t("Waiting for your approval to use Vault");
		case "sending":
			return t("Sending request");
		case "answered":
			return t("Answer received");
		case "withheld":
			switch (why) {
				case "too-large":
					return t("Answer too large to show");
				case "not-text":
					return t("Non-text answer withheld");
				case "sensitive":
				case null:
				case undefined:
					return t("Sensitive result withheld");
				default:
					return t("Answer withheld");
			}
		case "failed":
			return t("Not sent to the site");
		case "unknown":
			return t("Delivery uncertain");
		case "declined":
			return t("You declined");
		case "expired":
			return t("5 minutes passed. Nothing sent.");
		case "dropped":
			return t("Cancelled request");
	}
}
