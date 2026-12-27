import { useLayoutEffect, useRef, useState } from "react";
import type { VaultState, VaultView } from "../../src/vault/types.ts";
import { translate as t } from "./messages.ts";
import { usePane } from "./visibility.ts";

export const NEW_VAULT = "new-vault";
export function unavailable(state: VaultState) {
	if (state.ready) return;
	switch (state.reason) {
		case "not-set-up":
			return t("Unavailable: no key file on the host.");
		case "too-open":
			return t("Unavailable: Others can read the key file.");
		case "malformed":
			return t("Unavailable: invalid key file format.");
		case "unreadable":
			return t("Unavailable: cannot read the key file.");
	}
}
export function stateLabel(state: VaultView["state"]) {
	switch (state) {
		case "locked":
			return t("Locked");
		case "revoked":
			return t("Revoked");
		case "erasing":
			return t("Disabled, deletion pending");
		case "ready":
			return "";
	}
}
export function destination(host: string | null) {
	return host ? t("Only for {host}", { host }) : t("Storage only, no website");
}
export const lineCount = (count: number) =>
	count === 1 ? t("One line") : t("{count} lines", { count });
export interface Shape {
	length: number;
	lines: number;
	edge: boolean;
	leading?: boolean;
	sendable: boolean;
	tooLong?: boolean;
}
export function shape(text: string): Shape {
	const edge = text.trim() === text;
	return {
		length: Array.from(text).length,
		lines: text.split(/\r\n|[\r\n\u2028\u2029]/).length,
		edge,
		leading: text.trimStart() !== text,
		sendable: edge && /^[ -~]{8,4096}$/.test(text),
		tooLong: new TextEncoder().encode(text).length > 16384,
	};
}

/** A kept pane can lose its visit without unmounting. Discard late opens as well as visible text. */
export function usePrivateVisit(clear: () => void) {
	const pane = usePane();
	const current = useRef(clear);
	current.current = clear;
	const epoch = useRef(0);
	const [offline, setOffline] = useState(() => navigator.onLine === false);
	useLayoutEffect(() => {
		const forget = () => {
			epoch.current++;
			current.current();
		};
		const visibility = () => {
			if (document.visibilityState === "hidden" || pane?.shown === false)
				forget();
		};
		const lost = () => {
			forget();
			setOffline(true);
		};
		const back = () => setOffline(false);
		const stop = pane?.subscribe(visibility);
		window.addEventListener("pagehide", forget);
		document.addEventListener("visibilitychange", visibility);
		window.addEventListener("offline", lost);
		window.addEventListener("online", back);
		return () => {
			stop?.();
			forget();
			window.removeEventListener("pagehide", forget);
			document.removeEventListener("visibilitychange", visibility);
			window.removeEventListener("offline", lost);
			window.removeEventListener("online", back);
		};
	}, [pane]);
	return {
		offline,
		visit: () => {
			const started = epoch.current;
			return () =>
				epoch.current === started &&
				pane?.shown !== false &&
				document.visibilityState !== "hidden";
		},
	};
}
