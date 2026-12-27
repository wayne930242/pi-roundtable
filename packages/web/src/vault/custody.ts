import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { checkContent } from "./checks.ts";
import { readVaultKeys } from "./key.ts";
import { VaultError, type VaultPlace, type VaultSeal } from "./types.ts";

function associated({
	owner,
	note,
	contentVersion,
	host,
	place,
	header,
	write,
}: VaultPlace) {
	return Buffer.from(
		JSON.stringify([
			"rt-vault-note.v1",
			owner,
			note,
			contentVersion,
			host,
			place,
			header,
			write,
		]),
	);
}

export type VaultCustody = ReturnType<typeof vaultCustody>;

/** Private to the notebook. Rotation changes the first line; later keys only open existing rows. */
export function vaultCustody(keyFile?: string) {
	const { state, keys } = readVaultKeys(keyFile);
	const current = keys.entries().next().value;

	function decrypt(place: VaultPlace, row: VaultSeal): Buffer {
		const key = keys.get(row.keyId);
		if (!key || row.nonce.length !== 12 || row.sealed.length < 16)
			throw new VaultError("locked");
		let bytes: Buffer | undefined;
		try {
			const decipher = createDecipheriv("aes-256-gcm", key, row.nonce);
			decipher.setAAD(associated(place));
			decipher.setAuthTag(row.sealed.subarray(-16));
			bytes = decipher.update(row.sealed.subarray(0, -16));
			decipher.final();
			return bytes;
		} catch {
			bytes?.fill(0);
			throw new VaultError("locked");
		}
	}

	return {
		state: () => ({ ...state }),
		hasKey: (id: string) => keys.has(id),
		seal(place: VaultPlace, content: string): VaultSeal {
			if (!current) throw new VaultError("locked");
			checkContent(content);
			const [keyId, key] = current;
			const nonce = randomBytes(12);
			const cipher = createCipheriv("aes-256-gcm", key, nonce);
			cipher.setAAD(associated(place));
			const sealed = Buffer.concat([
				cipher.update(content, "utf8"),
				cipher.final(),
				cipher.getAuthTag(),
			]);
			return { keyId, nonce, sealed };
		},
		open(place: VaultPlace, row: VaultSeal): string {
			const bytes = decrypt(place, row);
			try {
				return bytes.toString("utf8");
			} finally {
				bytes.fill(0);
			}
		},
		async use<T>(
			place: VaultPlace,
			row: VaultSeal,
			run: (value: Buffer) => Promise<T>,
		): Promise<T> {
			const bytes = decrypt(place, row);
			try {
				return await run(bytes);
			} finally {
				bytes.fill(0);
			}
		},
	};
}
