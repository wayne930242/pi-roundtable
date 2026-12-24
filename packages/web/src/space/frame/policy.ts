import { createHash } from "node:crypto";

/**
 * Every feature a browser lets a page ask for, so that each is refused by name: there is no word
 * for "all". The frame's own tests ask Chromium for its list, which finds one that is missing.
 */
const FEATURES = [
	"accelerometer",
	"all-screens-capture",
	"ambient-light-sensor",
	"aria-notify",
	"attribution-reporting",
	"autofill",
	"autoplay",
	"bluetooth",
	"browsing-topics",
	"camera",
	"captured-surface-control",
	"ch-save-data",
	"ch-ua",
	"ch-ua-high-entropy-values",
	"ch-ua-mobile",
	"ch-ua-platform",
	"clipboard-read",
	"clipboard-write",
	"compute-pressure",
	"cross-origin-isolated",
	"deferred-fetch",
	"deferred-fetch-minimal",
	"digital-credentials-create",
	"digital-credentials-get",
	"direct-sockets",
	"display-capture",
	"encrypted-media",
	"focus-without-user-activation",
	"fullscreen",
	"gamepad",
	"geolocation",
	"gyroscope",
	"hid",
	"identity-credentials-get",
	"idle-detection",
	"interest-cohort",
	"join-ad-interest-group",
	"keyboard-map",
	"language-detector",
	"language-model",
	"local-fonts",
	"local-network-access",
	"magnetometer",
	"media-playback-while-not-visible",
	"microphone",
	"midi",
	"on-device-speech-recognition",
	"otp-credentials",
	"payment",
	"picture-in-picture",
	"private-aggregation",
	"private-state-token-issuance",
	"private-state-token-redemption",
	"proofreader",
	"publickey-credentials-create",
	"publickey-credentials-get",
	"rewriter",
	"run-ad-auction",
	"screen-wake-lock",
	"serial",
	"shared-storage",
	"shared-storage-select-url",
	"speaker-selection",
	"storage-access",
	"summarizer",
	"sync-xhr",
	"translator",
	"unload",
	"usb",
	"web-share",
	"window-management",
	"writer",
	"xr-spatial-tracking",
] as const;

/** The one name of a Trusted Types policy a frame may make, which its boot does. */
export const POLICY_NAME = "space-part";

/** The headers of a frame's document, whose one script is `script`. */
export function frameHeaders(script: string): Record<string, string> {
	const hash = createHash("sha256").update(script, "utf8").digest("base64");
	return {
		"content-type": "text/html;charset=utf-8",
		"content-security-policy": [
			"sandbox allow-scripts",
			"default-src 'none'",
			`script-src 'sha256-${hash}'`,
			"style-src 'unsafe-inline'",
			"img-src data:",
			"base-uri 'none'",
			"form-action 'none'",
			"frame-ancestors 'self'",
			"require-trusted-types-for 'script'",
			`trusted-types ${POLICY_NAME}`,
		].join("; "),
		// A policy refuses to show another site, and Chromium still connects to it first: the name of
		// the host would carry words out. This header ends every connection of the document, moves
		// and lookups included; Chromium has it from version 152 on, other browsers do not know it.
		"connection-allowlist": "()",
		"permissions-policy": FEATURES.map((name) => `${name}=()`).join(", "),
		// Sent for what it may do; no test of ours has shown that it does anything.
		"x-dns-prefetch-control": "off",
		"referrer-policy": "no-referrer",
		"x-content-type-options": "nosniff",
		"cache-control": "private, no-store",
	};
}
