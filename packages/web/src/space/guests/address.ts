import { oidcProvider } from "pi-roundtable/kit";

export const GOOGLE = oidcProvider("https://accounts.google.com");
export interface Excluded {
	owners: readonly string[];
	ownerSubs?: readonly string[];
}

/** ASCII before folding: a Unicode letter could otherwise turn into an ASCII one. */
export function parseAddress(value: unknown) {
	if (
		typeof value !== "string" ||
		value.length > 254 ||
		!/^[\x21-\x7e]+$/.test(value)
	)
		return undefined;
	const [local, domain, extra] = value.toLowerCase().split("@");
	if (
		!local ||
		!domain ||
		extra !== undefined ||
		local.length > 64 ||
		!/^[-a-z0-9!#$%&'*+/=?^_`{|}~.]+$/.test(local) ||
		/^\.|\.\.|\.$/.test(local) ||
		!domain.includes(".") ||
		domain
			.split(".")
			.some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
	)
		return undefined;
	const gmail = domain === "gmail.com" || domain === "googlemail.com";
	const user = gmail ? local.split("+")[0]?.replaceAll(".", "") : local;
	if (!user || (gmail && !/^[a-z0-9]+$/.test(user))) return undefined;
	return {
		address: value,
		canonical: `${user}@${gmail ? "gmail.com" : domain}`,
		gmail,
		plus: local.includes("+"),
	};
}

export const ownerAddress = ({ owners }: Excluded, canonical: string) =>
	owners.some((owner) => parseAddress(owner)?.canonical === canonical);

/** A changed address never takes a binding away. Proof is needed to take a waiting invitation. */
export function account(
	excluded: Excluded,
	claims: Readonly<Record<string, unknown>>,
) {
	const { sub, email, hd, name } = claims;
	const address = parseAddress(email);
	if (
		!address ||
		(address.gmail && address.plus) ||
		ownerAddress(excluded, address.canonical) ||
		typeof sub !== "string" ||
		!/^[\x21-\x7e]{1,256}$/.test(sub) ||
		excluded.ownerSubs?.includes(sub)
	)
		return undefined;
	const proven =
		claims.email_verified === true &&
		(address.gmail || (typeof hd === "string" && !!hd.trim()));
	return {
		...address,
		sub,
		proven,
		name: writerName(
			typeof name === "string" && name.isWellFormed() ? name : "",
		),
	};
}

/** Shown to the owner and in the tools; never fall back to the subject. */
export const writerName = (name: string) =>
	[...name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim()]
		.slice(0, 40)
		.join("");
