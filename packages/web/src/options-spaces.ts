import { checkDirOf } from "./assets.ts";
import type { SpaceGuestOptions } from "./guests/options.ts";
import { fail } from "./options-common.ts";
import type { ResolvedOptions, WebConsoleOptions } from "./options-types.ts";
import type { PageLook } from "./page-colors.ts";
import { parseAddress } from "./space/guests/address.ts";
import { LIMITS } from "./space/limits.ts";
import type { SeriesInfo, SpaceSource } from "./space/types.ts";

const ID = /^[a-z][a-z0-9_]{0,31}$/;
const isName = (value: unknown) =>
	typeof value === "string" &&
	value.trim() !== "" &&
	value.length <= LIMITS.name;

function checkSeries(at: string, id: string, series: SeriesInfo): void {
	if (!ID.test(id)) fail(`${at}.series.${id} must be a lower-case word`);
	const { name, unit, as } = series ?? {};
	if (
		!isName(name) ||
		(unit !== undefined && !isName(unit)) ||
		(as !== undefined && as !== "plain" && as !== "minutes")
	)
		fail(
			`${at}.series.${id} must be { name, unit?, as? }, and as is plain or minutes`,
		);
}

function checkSource(source: SpaceSource, index: number): void {
	const at = `spaces.sources[${index}]`;
	if (typeof source !== "object" || source === null)
		fail(`${at} must be { id, name, series, read }`);
	if (typeof source.id !== "string" || !ID.test(source.id))
		fail(`${at}.id must be a lower-case word such as watch`);
	if (!isName(source.name))
		fail(`${at}.name must be 1 to ${LIMITS.name} characters`);
	if (
		typeof source.series !== "object" ||
		source.series === null ||
		!Object.keys(source.series).length
	)
		fail(`${at}.series must name at least one series`);
	for (const [id, series] of Object.entries(source.series))
		checkSeries(at, id, series);
	const { days } = source;
	if (
		days !== undefined &&
		(!Number.isInteger(days) || days < 3 || days > LIMITS.days)
	)
		fail(`${at}.days must be a whole number from 3 to ${LIMITS.days}`);
	if (typeof source.read !== "function") fail(`${at}.read must be a function`);
}

/** The host's Spaces, if it wants them, with what they may read by its id. */
export function checkSpaces(
	spaces: WebConsoleOptions["spaces"],
	page: { assetDir: string | undefined; look: PageLook },
): ResolvedOptions["spaces"] {
	if (spaces === undefined) return undefined;
	if (typeof spaces !== "object" || spaces === null)
		fail("spaces must be an object such as { sources: [...] }");
	const { sources = [], builder, checker, guests } = spaces;
	if (guests !== undefined) checkGuests(guests);
	const model = builder?.model;
	if (
		builder !== undefined &&
		(typeof builder !== "object" || builder === null)
	)
		fail("spaces.builder must be an object such as { model }");
	if (model !== undefined && !/^[^/\s]+\/\S+$/.test(`${model}`))
		fail("spaces.builder.model must be <provider>/<id>");
	if (
		checker !== undefined &&
		(typeof checker?.run !== "function" || typeof checker.check !== "function")
	)
		fail("spaces.checker must be a sealed browser such as sealedBrowser()");
	if (!Array.isArray(sources)) fail("spaces.sources must be a list");
	const byId: Record<string, SpaceSource> = {};
	for (const [index, source] of sources.entries()) {
		checkSource(source, index);
		if (Object.hasOwn(byId, source.id))
			fail(`spaces.sources[${index}].id ${source.id} is there twice`);
		byId[source.id] = source;
	}
	return {
		sources: byId,
		...(guests && { guests }),
		...(model !== undefined && { builder: { model } }),
		...(checker && {
			check: {
				browser: checker,
				built: checkDirOf(page.assetDir),
				look: page.look,
			},
		}),
	};
}

function checkGuests(guest: SpaceGuestOptions) {
	const text = (v: unknown) =>
		typeof v === "string" &&
		v.length > 0 &&
		v === v.trim() &&
		v.isWellFormed() &&
		!/\p{Cc}/u.test(v);
	if (
		!guest ||
		!text(guest.hostname) ||
		URL.parse(`https://${guest.hostname}`)?.host !== guest.hostname ||
		!/^[a-z0-9.-]+(?::\d+)?$/.test(guest.hostname) ||
		guest.hostname
			.split(":")[0]
			?.split(".")
			.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
	)
		fail("spaces.guests.hostname must be a host name, without scheme or path");
	if (
		!text(guest.ownerName) ||
		!text(guest.clientId) ||
		!text(guest.clientSecret) ||
		!text(guest.listener)
	)
		fail("spaces.guests needs ownerName, clientId, clientSecret and listener");
	if (
		!Array.isArray(guest.owners) ||
		!guest.owners.length ||
		guest.owners.some((owner) => !parseAddress(owner))
	)
		fail("spaces.guests.owners must list the owners' addresses");
	if (
		guest.ownerSubs !== undefined &&
		(!Array.isArray(guest.ownerSubs) ||
			guest.ownerSubs.some((sub) => !text(sub)))
	)
		fail("spaces.guests.ownerSubs must list Google subjects");
	if (
		guest.keyFile !== undefined &&
		(!text(guest.keyFile) ||
			!/^guest(?:-[a-z0-9-]+)?\.key$/.test(guest.keyFile))
	)
		fail("spaces.guests.keyFile must be guest.key or guest-<name>.key");
}
