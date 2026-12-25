import { createHmac, randomBytes } from "node:crypto";
import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import type { Logger } from "pi-roundtable";
import { exchange } from "../auth/oidc-exchange.ts";
import {
	discoverProvider,
	type ProviderMetadata,
	urlOf,
} from "../auth/oidc-provider.ts";
import {
	cookieValue,
	PENDING_MS,
	PROVIDER_TIMEOUT_MS,
	same,
	sha256,
} from "../auth/oidc-support.ts";
import type { GuestDesk } from "./desk.ts";
import { type GuestLimits, remember } from "./limits.ts";
import type { SpaceGuestOptions } from "./options.ts";
import { guestPage } from "./page.ts";
import {
	cookie,
	newToken,
	sessionCookie,
	sessionHash,
	tokenHash,
} from "./sessions.ts";

const PENDING = "__Host-rt_guest_login";
const issuer = "https://accounts.google.com";
const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
interface Provider {
	metadata: ProviderMetadata;
	keys: JWTVerifyGetKey;
}
interface Pending {
	s: string;
	n: string;
	v: string;
	e: number;
}

/** The signed cookie holds the open state. Its signature expires with this replay cache on restart. */
export class GuestSignIn {
	readonly #instance = randomBytes(32);
	readonly #used = new Map<string, number>();
	#provider: Promise<Provider | undefined> | undefined;
	#until = 0;
	constructor(
		private readonly options: SpaceGuestOptions,
		private readonly key: Buffer,
		private readonly desk: GuestDesk,
		private readonly limits: GuestLimits,
		private readonly logger: Pick<Logger, "warn">,
	) {}

	async #discover(): Promise<Provider | undefined> {
		try {
			const metadata = await discoverProvider({ issuer, discoveryUrl });
			const keys = createRemoteJWKSet(urlOf(metadata.jwksUri), {
				timeoutDuration: PROVIDER_TIMEOUT_MS,
			});
			this.#until = Date.now() + 86400000;
			return { metadata, keys };
		} catch {
			this.#until = Date.now() + 30000;
			this.logger.warn("guest entry: discovery failed");
		}
	}
	#google() {
		if (!this.#provider || this.#until <= Date.now()) {
			this.#until = Infinity;
			this.#provider = this.#discover();
		}
		return this.#provider;
	}
	#mac(value: string) {
		return createHmac("sha256", this.key)
			.update(this.#instance)
			.update(value)
			.digest();
	}
	async login() {
		const { ownerName, hostname, clientId } = this.options;
		const google = await this.#google();
		if (!google) return guestPage("away", ownerName);
		const pending: Pending = {
			s: newToken(),
			n: newToken(),
			v: randomBytes(48).toString("base64url"),
			e: Date.now() + PENDING_MS,
		};
		const payload = Buffer.from(JSON.stringify(pending)).toString("base64url");
		const signed = `${payload}.${this.#mac(payload).toString("base64url")}`;
		const url = urlOf(google.metadata.authorizationEndpoint);
		url.search = new URLSearchParams({
			response_type: "code",
			client_id: clientId,
			redirect_uri: `https://${hostname}/auth/callback`,
			scope: "openid email profile",
			prompt: "select_account",
			state: pending.s,
			nonce: pending.n,
			code_challenge: sha256(pending.v).toString("base64url"),
			code_challenge_method: "S256",
		}).toString();
		return new Response(null, {
			status: 303,
			headers: {
				location: url.href,
				"set-cookie": cookie(PENDING, signed, PENDING_MS / 1000),
			},
		});
	}
	#pending(request: Request, params: URLSearchParams) {
		const value = cookieValue(request.headers.get("cookie"), PENDING);
		if (!value || value.length > 1024) return;
		const [payload, mac, extra] = value.split(".");
		if (
			!payload ||
			!mac ||
			extra !== undefined ||
			!same(this.#mac(payload), Buffer.from(mac, "base64url"))
		)
			return;
		const pending = JSON.parse(
			Buffer.from(payload, "base64url").toString(),
		) as Pending;
		if (
			params.getAll("state").length !== 1 ||
			params.get("state") !== pending.s ||
			this.#used.has(pending.s) ||
			pending.e <= Date.now()
		)
			return;
		return pending;
	}
	async callback(request: Request) {
		const params = new URL(request.url).searchParams;
		const pending = this.#pending(request, params);
		const { ownerName, hostname } = this.options;
		// A newer tab may still need the cookie it put here.
		if (!pending) return guestPage("restart", ownerName, "", hostname);
		const response = await this.#complete(request, params, pending);
		if (response.status === 429) {
			// Admission failed before any exchange. A different tab may already have begun again.
			const page = guestPage("away", ownerName);
			page.headers.set(
				"retry-after",
				response.headers.get("retry-after") ?? "60",
			);
			return new Response(page.body, { status: 429, headers: page.headers });
		}
		response.headers.append("set-cookie", cookie(PENDING, "", 0));
		return response;
	}
	async #complete(request: Request, params: URLSearchParams, pending: Pending) {
		const { ownerName, hostname, clientId, clientSecret } = this.options;
		const code = params.get("code");
		if (
			params.has("error") ||
			!code ||
			code.length > 4096 ||
			params.getAll("code").length !== 1
		) {
			this.logger.warn("guest entry: no valid pending sign-in");
			return guestPage("refused", ownerName);
		}
		return this.limits.google(
			request.headers.get("cf-connecting-ip") ?? "unknown",
			async () => {
				// Spend synchronously before the first await. At 20 exchanges/minute,
				// ten minutes of live states fit without evicting any on a login flood.
				const now = Date.now();
				for (const [state, expiry] of this.#used)
					if (expiry <= now) this.#used.delete(state);
				remember(this.#used, pending.s, pending.e);
				const google = await this.#google();
				if (!google) return guestPage("away", ownerName);
				try {
					const claims = await exchange(
						{
							settings: { issuer, clientId },
							metadata: google.metadata,
							origin: `https://${hostname}`,
							mount: "",
							clientSecret,
						},
						google.keys,
						code,
						pending,
					);
					if (
						typeof claims.exp !== "number" ||
						(claims.azp !== undefined && claims.azp !== clientId) ||
						(Array.isArray(claims.aud) &&
							claims.aud.length > 1 &&
							claims.azp !== clientId)
					)
						return guestPage("refused", ownerName);
					const token = newToken();
					const ok = await this.limits.database.run(() =>
						this.desk.signIn(claims, tokenHash(token), sessionHash(request)),
					);
					if (ok instanceof Response) return ok;
					if (!ok) {
						this.logger.warn("guest entry: account refused");
						return guestPage(
							"refused",
							ownerName,
							typeof claims.email === "string"
								? claims.email.slice(0, 254)
								: "",
						);
					}
					return new Response(null, {
						status: 303,
						headers: { location: "/", "set-cookie": sessionCookie(token) },
					});
				} catch {
					this.logger.warn("guest entry: sign-in failed");
					return guestPage("away", ownerName);
				}
			},
		);
	}
}
