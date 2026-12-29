import type { Migration } from "pi-roundtable";
import { HostCardLog } from "../host/cards.ts";
import { RoomReads } from "../host/reads.ts";
import { NOTICE_MIGRATIONS } from "../notices/mount.ts";
import {
	pocketActsMigration,
	pocketKnightsMigration,
	pocketMigration,
} from "../pocket/migration.ts";
import { PersonCharacters } from "../profile/characters.ts";
import { PushMutes } from "../push/mutes.ts";
import { PushSubscriptions } from "../push/subscriptions.ts";
import { guestsMigration } from "../space/guests/migration.ts";
import {
	spaceActsMigration,
	spaceDraftsMigration,
	spaceMarksMigration,
	spacesMigration,
} from "../space/migration.ts";
import { vaultNotesMigration, vaultUsesMigration } from "../vault/migration.ts";
import { CardLog } from "./card-log.ts";
import { RoomLayout } from "./layout.ts";
import { RoomLog } from "./room-log.ts";
import { roomResetsMigration } from "./room-resets.ts";
import { purgedSegmentsMigration } from "./segment-purge.ts";
import { taskRequestsMigration } from "./task-requests.ts";
import { WebThreads } from "./threads.ts";

/** The tables the app keeps; the plugin lists them as its own migrations. */
export const APP_MIGRATIONS: readonly Migration[] = [
	RoomLog.migration,
	RoomLog.hostMigration,
	RoomLog.noteMigration,
	RoomLog.intercomMigration,
	RoomLog.startOverMigration,
	RoomLog.jsonValuesMigration,
	RoomLog.deliveryMigration,
	RoomLog.questionOriginMigration,
	RoomLog.replyMigration,
	roomResetsMigration,
	RoomLog.blockAnswersMigration,
	RoomLog.blockAnswersMessageIndexMigration,
	HostCardLog.migration,
	HostCardLog.keepMigration,
	HostCardLog.jsonValuesMigration,
	RoomReads.migration,
	CardLog.migration,
	CardLog.jsonValuesMigration,
	WebThreads.migration,
	WebThreads.dismissedMigration,
	PushSubscriptions.migration,
	PushMutes.migration,
	RoomLayout.migration,
	RoomLayout.hiddenMigration,
	PersonCharacters.migration,
	...NOTICE_MIGRATIONS,
	pocketMigration,
	pocketKnightsMigration,
	taskRequestsMigration,
	pocketActsMigration,
	spacesMigration,
	spaceActsMigration,
	spaceMarksMigration,
	spaceDraftsMigration,
	guestsMigration,
	vaultNotesMigration,
	vaultUsesMigration,
	purgedSegmentsMigration,
];
