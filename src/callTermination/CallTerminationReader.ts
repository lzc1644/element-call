/*
Copyright 2026 Element Creations Ltd.
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type RTCSlot } from "@element-hq/matrixrtc-sdk";
import {
  type IRoomTimelineData,
  type MatrixClient,
  type MatrixEvent,
  MatrixEventEvent,
  RoomEvent as MatrixRoomEvent,
  type Room as MatrixRoom,
} from "matrix-js-sdk";
import { logger } from "matrix-js-sdk/lib/logger";
import {
  MatrixRTCSessionEvent,
  type MatrixRTCSession,
} from "matrix-js-sdk/lib/matrixrtc";
import { combineLatest, map, Observable, of, Subject, switchMap } from "rxjs";

import {
  isCallTerminationEvent,
  isCallModerationEvent,
  parseCallTerminationEvent,
  type TerminationEvent,
} from ".";
import { type ObservableScope } from "../state/ObservableScope";
import { CALL_CONTROL_KEY } from "./CallModeration";

/**
 * A sender which has just left may still have a termination event in flight.
 * Keep that sender eligible briefly, but do not grant an old participant
 * indefinite authority over a later call occurrence.
 */
const DEPARTED_PARTICIPANT_GRACE_MS = 30_000;
/** Allow small client/server clock and event-loop skew at the leave boundary. */
const DEPARTED_EVENT_CLOCK_SKEW_MS = 5_000;
/** Bound encrypted events waiting for a Decrypted callback. */
const MAX_PENDING_EVENT_IDS = 256;
const MAX_EMITTED_EVENT_IDS = 256;
const MAX_DEPARTED_MEMBERSHIPS = 256;
const MODERATION_MAX_AGE_MS = 30_000;

type ObservedMembership = {
  userId: string;
  createdTs?: number;
  leftAt?: number;
};

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

type TerminationRoom = Pick<MatrixRoom, "roomId" | "on" | "off">;
type TerminationEventClient = Pick<
  MatrixClient,
  "on" | "off" | "decryptEventIfNeeded"
>;
type TerminationClient = TerminationEventClient &
  Pick<MatrixClient, "getUserId" | "getDeviceId">;

export type CallTerminationSource =
  | MatrixRTCSession
  | { room: TerminationRoom; slot: Pick<RTCSlot, "roomId" | "members$"> };

interface TerminationMembership {
  userId: string;
  deviceId: string;
  eventId: string;
  createdTs: number;
}

/**
 * Listens for call termination events from a RTCSession and emits
 * termination events for consumption by the CallViewModel.
 *
 * A termination is admitted only when it arrived as a live event, belongs to
 * this room, has a valid sender-bound payload, and was sent by a participant
 * observed in this MatrixRTC session. A short departed-participant grace
 * period covers the normal send-then-leave ordering without treating everyone
 * who ever joined as permanently authorised.
 *
 * An admitted termination envelope asks participants to leave regardless of
 * whether they are using a standalone client or a native widget host.
 */
export class CallTerminationReader {
  private readonly terminationSubject$ = new Subject<TerminationEvent>();
  private readonly moderationSubject$ = new Subject<{
    content: unknown;
    sender: string;
    requiresConfirmation: boolean;
  }>();
  public readonly moderation$ = this.moderationSubject$.asObservable();
  private readonly emittedEventIds = new Set<string>();
  private readonly liveEvents = new Map<
    string,
    { receivedAt: number; ageMs: number | undefined }
  >();
  private readonly observedMemberships = new Map<string, ObservedMembership>();
  private localJoinedAt: number | undefined;
  private readonly room: TerminationRoom;
  private readonly eventClient: TerminationEventClient;

  /**
   * Emits an admitted termination, including another device on this account
   * or this device's server echo. The call lifecycle handles leaving once.
   */
  public readonly termination$ = this.terminationSubject$.asObservable();

  public constructor(
    private readonly scope: ObservableScope,
    source: CallTerminationSource,
    private readonly client: TerminationClient,
  ) {
    this.room = source.room;
    this.eventClient = "slot" in source ? client : source.room.client;
    terminationMemberships$(source)
      .pipe(scope.bind())
      .subscribe((memberships) => this.observeMemberships(memberships));

    // `liveEvent` excludes back-pagination and cache insertion. A decrypted
    // event is accepted later only when this live timeline pass remembered its
    // event ID.
    this.room.on(MatrixRoomEvent.Timeline, this.handleTimelineEvent);
    this.scope.onEnd(() =>
      this.room.off(MatrixRoomEvent.Timeline, this.handleTimelineEvent),
    );

    this.eventClient.on(MatrixEventEvent.Decrypted, this.handleDecryptedEvent);
    this.scope.onEnd(() =>
      this.eventClient.off(
        MatrixEventEvent.Decrypted,
        this.handleDecryptedEvent,
      ),
    );
  }

  private observeMemberships(memberships: TerminationMembership[]): void {
    const now = Date.now();
    this.pruneDepartedMemberships(now);
    const currentKeys = new Set<string>();

    for (const membership of memberships) {
      const key = `${membership.userId}\u0000${membership.eventId}`;
      currentKeys.add(key);
      const createdTs = membership.createdTs;
      // A live timeline insertion (including delayed decryption) can belong to
      // our previous join. Use this device's membership, not another device of
      // the same account, and never move the admission boundary backwards.
      if (
        membership.userId === this.client.getUserId() &&
        membership.deviceId === this.client.getDeviceId() &&
        isPositiveFiniteNumber(createdTs)
      ) {
        this.localJoinedAt = Math.max(
          this.localJoinedAt ?? createdTs,
          createdTs,
        );
      }
      this.observedMemberships.set(key, {
        userId: membership.userId,
        createdTs: isPositiveFiniteNumber(createdTs) ? createdTs : undefined,
        // A membership which is present again is current, not departed.
        leftAt: undefined,
      });
    }

    for (const [key, observed] of this.observedMemberships) {
      if (currentKeys.has(key)) continue;
      if (observed.leftAt === undefined) observed.leftAt = now;
    }
  }

  private pruneDepartedMemberships(now: number): void {
    const departed: Array<[string, number]> = [];
    for (const [key, observed] of this.observedMemberships) {
      if (observed.leftAt === undefined) continue;
      if (now - observed.leftAt > DEPARTED_PARTICIPANT_GRACE_MS) {
        this.observedMemberships.delete(key);
        continue;
      }
      departed.push([key, observed.leftAt]);
    }

    departed.sort(([, leftAtA], [, leftAtB]) => leftAtA - leftAtB);
    while (departed.length > MAX_DEPARTED_MEMBERSHIPS) {
      const oldest = departed.shift();
      if (oldest === undefined) break;
      this.observedMemberships.delete(oldest[0]);
    }
  }

  private handleTimelineEvent = (
    event: MatrixEvent,
    _room?: MatrixRoom,
    toStartOfTimeline?: boolean,
    removed?: boolean,
    data?: IRoomTimelineData,
  ): void => {
    if (
      removed === true ||
      toStartOfTimeline === true ||
      data?.liveEvent !== true
    ) {
      return;
    }

    const eventId = event.getId();
    if (!eventId) return;

    if (
      isCallTerminationEvent(event) ||
      isCallModerationEvent(event) ||
      event.isEncrypted()
    ) {
      this.rememberLiveEvent(eventId, event);
      this.handleTerminationEvent(event);
    }
  };

  private handleDecryptedEvent = (event: MatrixEvent): void => {
    const eventId = event.getId();
    if (!eventId || !this.liveEvents.has(eventId)) return;
    this.handleTerminationEvent(event);
  };

  /**
   * Handle incoming Matrix events, filtering for termination events.
   */
  private handleTerminationEvent = (event: MatrixEvent): void => {
    const room = this.room;
    const eventId = event.getId();

    // Decrypted events might come from a different room.
    if (event.getRoomId() !== room.roomId) return;

    // Skip any events that are still sending.
    if (event.isSending()) return;

    const sender = event.getSender();

    // Skip events without sender or ID, or events already admitted.
    if (!sender || !eventId) return;
    if (this.emittedEventIds.has(eventId)) return;

    if (isCallModerationEvent(event) && !isCallTerminationEvent(event)) {
      if (event.isBeingDecrypted() || event.isDecryptionFailure()) return;
      const receipt = this.liveEvents.get(eventId);
      this.liveEvents.delete(eventId);
      if (
        !receipt ||
        event.isState() ||
        event.isRedacted() ||
        !Number.isSafeInteger(event.getTs()) ||
        event.getTs() <= 0 ||
        performance.now() - receipt.receivedAt + (receipt.ageMs ?? 0) >
          MODERATION_MAX_AGE_MS
      )
        return;
      this.rememberEmittedEvent(eventId);
      this.moderationSubject$.next({
        content: event.getContent()[CALL_CONTROL_KEY],
        sender,
        requiresConfirmation: receipt.ageMs === undefined,
      });
      return;
    }

    if (!isCallTerminationEvent(event)) {
      // An encrypted event has no usable type/content until it is decrypted.
      // Decryption re-enters this same handler and therefore cannot bypass
      // the live-event or participant checks below.
      if (event.isDecryptionFailure()) return;
      if (!event.isEncrypted()) {
        this.liveEvents.delete(eventId);
        return;
      }
      if (event.isBeingDecrypted()) return;
      void this.eventClient
        .decryptEventIfNeeded(event)
        .catch((error) =>
          logger.warn(`Failed to decrypt termination event ${eventId}`, error),
        );
      return;
    }

    if (event.isBeingDecrypted() || event.isDecryptionFailure()) return;

    const termination = parseCallTerminationEvent(event);
    if (!termination) {
      logger.warn(`Invalid termination event content from ${sender}`);
      this.liveEvents.delete(eventId);
      return;
    }

    if (
      this.localJoinedAt !== undefined &&
      event.getTs() < this.localJoinedAt
    ) {
      this.liveEvents.delete(eventId);
      return;
    }

    if (!this.isObservedParticipant(sender, event.getTs())) {
      logger.warn(
        `Ignoring termination event from an unobserved participant ${sender}`,
      );
      this.liveEvents.delete(eventId);
      return;
    }

    logger.info(`Call terminated by ${termination.terminatedBy}`);

    // Mark only after every admission check succeeds. A pass which is still
    // decrypting must be allowed to re-enter this path.
    this.liveEvents.delete(eventId);
    this.rememberEmittedEvent(eventId);
    this.terminationSubject$.next(termination);
  };

  private isObservedParticipant(
    sender: string,
    eventTimestamp: number,
  ): boolean {
    const now = Date.now();
    this.pruneDepartedMemberships(now);
    const memberships = [...this.observedMemberships.values()].filter(
      (membership) => membership.userId === sender,
    );
    const currentMemberships = memberships.filter(
      (membership) => membership.leftAt === undefined,
    );
    const candidates =
      currentMemberships.length > 0
        ? currentMemberships
        : memberships.filter(
            (membership) =>
              membership.leftAt !== undefined &&
              now - membership.leftAt <= DEPARTED_PARTICIPANT_GRACE_MS &&
              eventTimestamp <=
                membership.leftAt + DEPARTED_EVENT_CLOCK_SKEW_MS,
          );

    return candidates.some(
      (membership) =>
        !isPositiveFiniteNumber(membership.createdTs) ||
        eventTimestamp >= membership.createdTs,
    );
  }

  private rememberLiveEvent(eventId: string, event: MatrixEvent): void {
    if (this.liveEvents.has(eventId)) return;
    const age = event.getAge();
    this.liveEvents.set(eventId, {
      receivedAt: performance.now(),
      ageMs:
        age !== undefined && Number.isSafeInteger(age)
          ? Math.max(0, age)
          : undefined,
    });
    while (this.liveEvents.size > MAX_PENDING_EVENT_IDS) {
      const oldestEventId = this.liveEvents.keys().next().value;
      if (oldestEventId === undefined) break;
      this.liveEvents.delete(oldestEventId);
    }
  }

  private rememberEmittedEvent(eventId: string): void {
    this.emittedEventIds.add(eventId);
    while (this.emittedEventIds.size > MAX_EMITTED_EVENT_IDS) {
      const oldestEventId = this.emittedEventIds.keys().next().value;
      if (oldestEventId === undefined) break;
      this.emittedEventIds.delete(oldestEventId);
    }
  }
}

function terminationMemberships$(
  source: CallTerminationSource,
): Observable<TerminationMembership[]> {
  if ("slot" in source) {
    if (source.slot.roomId !== source.room.roomId)
      throw new Error("The termination source must belong to the call's room");
    return source.slot.members$.pipe(
      switchMap((members) =>
        members.length === 0
          ? of([])
          : combineLatest(
              members.map((member) =>
                member.membershipEvent$.pipe(
                  map((event) => ({
                    userId: member.userId,
                    deviceId: member.deviceId,
                    ...event,
                  })),
                ),
              ),
            ),
      ),
    );
  }

  // Preserve callers that explicitly supply their own JS-SDK session.
  return new Observable((subscriber) => {
    const update = (): void =>
      subscriber.next(
        source.memberships
          .filter((membership) => membership.slotId === source.slotId)
          .map((membership) => ({
            userId: membership.userId,
            deviceId: membership.deviceId,
            eventId: membership.eventId,
            createdTs: membership.createdTs(),
          })),
      );
    update();
    source.on(MatrixRTCSessionEvent.MembershipsChanged, update);
    return () => source.off(MatrixRTCSessionEvent.MembershipsChanged, update);
  });
}
