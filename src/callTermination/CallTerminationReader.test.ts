/*
Copyright 2026 Element Creations Ltd.
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type IRoomTimelineData,
  MatrixEvent,
  MatrixEventEvent,
  RoomEvent as MatrixRoomEvent,
} from "matrix-js-sdk";
import { EventStatus } from "matrix-js-sdk/lib/models/event";
import { BehaviorSubject } from "rxjs";
import { describe, expect, test, vi } from "vitest";

import { CallTerminationEventType, ElementCallTerminateEventType } from ".";
import {
  mockRTCMember,
  mockRTCSlot,
  mockRtcMembership,
  testScope,
} from "../utils/test";
import {
  alice,
  aliceDeviceId,
  local,
  localRtcMember,
  localRtcMemberDevice2,
} from "../utils/test-fixtures";
import { getBasicRTCSession } from "../utils/test-viewmodel";
import { CALL_CONTROL_KEY } from "./CallModeration";
import { CallTerminationReader } from "./CallTerminationReader";

function emitTimeline(
  rtcSession: ReturnType<typeof getBasicRTCSession>["rtcSession"],
  event: MatrixEvent,
  options: { liveEvent?: boolean; toStartOfTimeline?: boolean } = {},
): void {
  rtcSession.room.emit(
    MatrixRoomEvent.Timeline,
    event,
    rtcSession.room,
    options.toStartOfTimeline ?? false,
    false,
    {
      liveEvent: options.liveEvent ?? true,
    } as IRoomTimelineData,
  );
}

test.each([
  { serverTs: 1_000, age: 500, decryptWait: 0, admitted: true },
  { serverTs: 2_000_000, age: 500, decryptWait: 0, admitted: true },
  { serverTs: 1_000, age: 30_001, decryptWait: 0, admitted: false },
  { serverTs: 1_000, age: 28_000, decryptWait: 1_000, admitted: true },
  { serverTs: 1_000, age: 28_000, decryptWait: 3_000, admitted: false },
])(
  "times moderation by server age plus decryption wait: %j",
  ({ serverTs, age, decryptWait, admitted }) => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    try {
      vi.setSystemTime(500_000);
      const { rtcSession } = getBasicRTCSession([local, alice]);
      const reader = new CallTerminationReader(
        testScope(),
        rtcSession.asMockedSession(),
        rtcSession.room.client,
      );
      const onControl = vi.fn();
      reader.moderation$.subscribe(onControl);
      const content = { [CALL_CONTROL_KEY]: { id: "directed" } };
      const event = new MatrixEvent({
        room_id: rtcSession.room.roomId,
        event_id: "$moderation:example.org",
        sender: alice.userId,
        type: decryptWait ? "m.room.encrypted" : CallTerminationEventType,
        origin_server_ts: serverTs,
        content: decryptWait ? { algorithm: "m.megolm.v1.aes-sha2" } : content,
        unsigned: { age },
      });
      emitTimeline(rtcSession, event, { liveEvent: false });
      expect(onControl).not.toHaveBeenCalled();
      emitTimeline(rtcSession, event);
      if (decryptWait) {
        expect(onControl).not.toHaveBeenCalled();
        vi.advanceTimersByTime(decryptWait);
        event.event.type = CallTerminationEventType;
        event.event.content = content;
        rtcSession.room.client.emit(MatrixEventEvent.Decrypted, event);
      }
      if (!admitted) {
        expect(onControl).not.toHaveBeenCalled();
        return;
      }
      expect(onControl).toHaveBeenCalledExactlyOnceWith({
        content: content[CALL_CONTROL_KEY],
        sender: alice.userId,
        requiresConfirmation: false,
      });
    } finally {
      vi.useRealTimers();
    }
  },
);

describe.each([CallTerminationEventType, ElementCallTerminateEventType])(
  "CallTerminationReader (%s transport)",
  (eventType) => {
    runReaderTests(eventType);
  },
);

function runReaderTests(eventType: string): void {
  test("uses the non-default SDK slot's members, never the client's default session", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const scope = testScope();
    const membership = mockRtcMembership("@bob:example.org", "BOB", {
      membership: { created_ts: 1000 },
    });
    const members$ = new BehaviorSubject([
      mockRTCMember(false, { membership }),
    ]);
    const slot = mockRTCSlot(scope, { roomId: rtcSession.room.roomId });
    Object.assign(slot, {
      application: "com.example.call",
      id: "OTHER",
      members$,
    });
    Object.defineProperty(rtcSession.room.client, "matrixRTC", {
      get: () => {
        throw new Error("Default session must not be consulted");
      },
    });
    const reader = new CallTerminationReader(
      scope,
      { room: rtcSession.room, slot },
      rtcSession.room.client,
    );
    const onTermination = vi.fn();
    reader.termination$.subscribe(onTermination);

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
      }),
    );
    expect(onTermination).not.toHaveBeenCalled();
    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: membership.userId,
      }),
    );
    expect(onTermination).toHaveBeenCalledExactlyOnceWith({
      terminatedBy: membership.userId,
      timestamp: 12345,
      reason: undefined,
    });

    scope.end();
    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: membership.userId,
        eventId: "$after-end",
      }),
    );
    expect(onTermination).toHaveBeenCalledOnce();
  });

  test("SDK membership renewals retain the local join boundary on a reused member", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const scope = testScope();
    const localMember = mockRTCMember(true, { membership: localRtcMember });
    const localEvent$ = new BehaviorSubject({
      eventId: "$first-join",
      createdTs: 1000,
    });
    localMember.membershipEvent$ = localEvent$;
    const aliceMember = mockRTCMember(false, {
      membership: mockRtcMembership(alice.userId, aliceDeviceId, {
        membership: { created_ts: 1000 },
      }),
    });
    const slot = mockRTCSlot(scope, {
      roomId: rtcSession.room.roomId,
      localMember$: new BehaviorSubject(localMember),
      remoteMembers$: new BehaviorSubject([aliceMember]),
    });
    Object.assign(slot, { application: "com.example.call", id: "OTHER" });
    const reader = new CallTerminationReader(
      scope,
      { room: rtcSession.room, slot },
      rtcSession.room.client,
    );
    const onTermination = vi.fn();
    reader.termination$.subscribe(onTermination);
    localEvent$.next({ eventId: "$second-join", createdTs: 5000 });

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        originServerTs: 2000,
      }),
    );
    expect(onTermination).not.toHaveBeenCalled();
    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        eventId: "$current",
        originServerTs: 6000,
      }),
    );
    expect(onTermination).toHaveBeenCalledOnce();
  });

  test("rejects an SDK slot from another room", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const scope = testScope();
    const slot = mockRTCSlot(scope, { roomId: "!other:example.org" });
    expect(
      () =>
        new CallTerminationReader(
          scope,
          { room: rtcSession.room, slot },
          rtcSession.room.client,
        ),
    ).toThrow("must belong to the call's room");
  });

  test("emits a live termination event sent by another participant", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
      }),
    );

    expect(terminations).toStrictEqual([
      {
        terminatedBy: alice.userId,
        reason: undefined,
        timestamp: 12345,
      },
    ]);
  });

  test("admits termination from another device on the same account", () => {
    const { rtcSession } = getBasicRTCSession(
      [local],
      [localRtcMember, localRtcMemberDevice2],
    );
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: localRtcMember.userId,
      }),
    );

    expect(terminations).toStrictEqual([
      {
        terminatedBy: localRtcMember.userId,
        reason: undefined,
        timestamp: 12345,
      },
    ]);
  });

  test("admits this device's server echo, but not its unsent local event", () => {
    const { rtcSession } = getBasicRTCSession([local]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const onTermination = vi.fn();
    reader.termination$.subscribe(onTermination);
    const event = makeTerminationEvent({
      roomId: rtcSession.room.roomId,
      sender: localRtcMember.userId,
    });
    event.setStatus(EventStatus.SENDING);
    emitTimeline(rtcSession, event);
    event.setStatus(EventStatus.NOT_SENT);
    emitTimeline(rtcSession, event);
    expect(onTermination).not.toHaveBeenCalled();

    event.setStatus(null);
    emitTimeline(rtcSession, event);
    emitTimeline(rtcSession, event);
    expect(onTermination).toHaveBeenCalledOnce();
  });

  test.each([
    [{}, "missing fields"],
    [{ terminated_by: 42, timestamp: 12345 }, "wrong terminated_by type"],
    [
      { terminated_by: alice.userId, timestamp: Number.NaN },
      "non-finite timestamp",
    ],
    [{ terminated_by: alice.userId, timestamp: 0 }, "non-positive timestamp"],
    [
      {
        terminated_by: alice.userId,
        timestamp: 12345,
        reason: { invalid: true },
      },
      "wrong reason type",
    ],
  ])("ignores malformed content (%s)", (content, _description) => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        content,
      }),
    );

    expect(terminations).toStrictEqual([]);
  });

  test("uses the authenticated sender instead of a forged terminated_by", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        content: {
          terminated_by: localRtcMember.userId,
          timestamp: 12345,
        },
      }),
    );

    expect(terminations).toStrictEqual([]);
  });

  test("ignores wrong event types and rooms", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        type: "m.room.message",
      }),
    );
    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: "!other:example.org",
        sender: alice.userId,
        eventId: "$wrong-room:example.org",
      }),
    );

    expect(terminations).toStrictEqual([]);
  });

  test("rejects a room member who is not a call participant", () => {
    const { rtcSession } = getBasicRTCSession([local, alice], [localRtcMember]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const onTermination = vi.fn();
    reader.termination$.subscribe(onTermination);
    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
      }),
    );
    expect(onTermination).not.toHaveBeenCalled();
  });

  test("rejects participants from another MatrixRTC slot", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    Object.assign(rtcSession, { slotId: "m.call#another-call" });
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
      }),
    );

    expect(terminations).toStrictEqual([]);
  });

  test("does not admit history, including a later decrypted event", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );
    const event = makeTerminationEvent({
      roomId: rtcSession.room.roomId,
      sender: alice.userId,
      eventId: "$historical:example.org",
    });

    emitTimeline(rtcSession, event, {
      liveEvent: false,
      toStartOfTimeline: true,
    });
    rtcSession.room.client.emit(MatrixEventEvent.Decrypted, event);

    expect(terminations).toStrictEqual([]);
  });

  test("deduplicates an admitted event", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );
    const event = makeTerminationEvent({
      roomId: rtcSession.room.roomId,
      sender: alice.userId,
      eventId: "$duplicate:example.org",
    });

    emitTimeline(rtcSession, event);
    emitTimeline(rtcSession, event);

    expect(terminations).toHaveLength(1);
  });

  test("re-admits an encrypted event only after it decrypts", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );
    const event = new MatrixEvent({
      room_id: rtcSession.room.roomId,
      event_id: "$encrypted:example.org",
      sender: alice.userId,
      type: "m.room.encrypted",
      origin_server_ts: 12345,
      content: { algorithm: "m.megolm.v1.aes-sha2" },
    });
    vi.spyOn(rtcSession.room.client, "decryptEventIfNeeded").mockImplementation(
      async () => {
        event.event.type = eventType;
        event.event.content = encodeContent({
          terminated_by: alice.userId,
          timestamp: 12345,
        });
        rtcSession.room.client.emit(MatrixEventEvent.Decrypted, event);
        await Promise.resolve();
      },
    );

    emitTimeline(rtcSession, event);

    expect(terminations).toStrictEqual([
      {
        terminatedBy: alice.userId,
        reason: undefined,
        timestamp: 12345,
      },
    ]);
  });

  test("rejects a termination before the observed participant membership", () => {
    const staleMembership = mockRtcMembership(alice.userId, aliceDeviceId, {
      membership: { created_ts: 50000 },
    });
    const { rtcSession } = getBasicRTCSession(
      [local, alice],
      [localRtcMember, staleMembership],
    );
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        originServerTs: 40000,
        content: {
          terminated_by: alice.userId,
          timestamp: 40000,
        },
      }),
    );

    expect(terminations).toStrictEqual([]);
  });

  test("rejects a stale event after the sender rejoins the session", () => {
    const oldMembership = mockRtcMembership(alice.userId, aliceDeviceId, {
      membership: { created_ts: 1000 },
    });
    const newMembership = mockRtcMembership(alice.userId, aliceDeviceId, {
      membership: { created_ts: 5000 },
    });
    const { rtcSession, rtcMemberships$ } = getBasicRTCSession(
      [local, alice],
      [localRtcMember, oldMembership],
    );
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );

    rtcMemberships$.next([localRtcMember]);
    rtcMemberships$.next([localRtcMember, newMembership]);
    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        originServerTs: 2000,
        content: {
          terminated_by: alice.userId,
          timestamp: 2000,
        },
      }),
    );

    expect(terminations).toStrictEqual([]);
  });

  test.each([false, true])(
    "rejects an old event after the local device rejoins (encrypted: %s)",
    (encrypted) => {
      const aliceMembership = mockRtcMembership(alice.userId, aliceDeviceId, {
        membership: { created_ts: 1000 },
      });
      const localMembership = (createdTs: number) =>
        mockRtcMembership(localRtcMember.userId, localRtcMember.deviceId, {
          membership: { created_ts: createdTs },
        });
      const { rtcSession, rtcMemberships$ } = getBasicRTCSession(
        [local, alice],
        [localMembership(1000), aliceMembership],
      );
      const reader = new CallTerminationReader(
        testScope(),
        rtcSession.asMockedSession(),
        rtcSession.room.client,
      );
      const terminations: unknown[] = [];
      reader.termination$.subscribe((event) => terminations.push(event));
      const event = makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        originServerTs: 3000,
      });
      if (encrypted) {
        event.event.type = "m.room.encrypted";
        emitTimeline(rtcSession, event);
      }
      rtcMemberships$.next([aliceMembership]);
      rtcMemberships$.next([localMembership(5000), aliceMembership]);
      if (encrypted) {
        event.event.type = eventType;
        rtcSession.room.client.emit(MatrixEventEvent.Decrypted, event);
      } else {
        emitTimeline(rtcSession, event);
      }
      expect(terminations).toEqual([]);

      emitTimeline(
        rtcSession,
        makeTerminationEvent({
          roomId: rtcSession.room.roomId,
          sender: alice.userId,
          eventId: "$current-call:example.org",
          originServerTs: 6000,
        }),
      );
      expect(terminations).toHaveLength(1);
    },
  );

  test("keeps a participant eligible after their membership leaves", () => {
    const { rtcSession, rtcMemberships$ } = getBasicRTCSession([local, alice]);
    const reader = new CallTerminationReader(
      testScope(),
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );
    rtcMemberships$.next([localRtcMember]);

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        originServerTs: Date.now(),
        content: {
          terminated_by: alice.userId,
          timestamp: Date.now(),
        },
      }),
    );

    expect(terminations).toHaveLength(1);
  });

  test("rejects a new event after the departed-sender grace window", () => {
    vi.useFakeTimers();
    try {
      const leftAt = new Date("2026-09-20T00:00:00.000Z");
      vi.setSystemTime(leftAt);
      const { rtcSession, rtcMemberships$ } = getBasicRTCSession([
        local,
        alice,
      ]);
      const reader = new CallTerminationReader(
        testScope(),
        rtcSession.asMockedSession(),
        rtcSession.room.client,
      );
      const terminations: unknown[] = [];
      reader.termination$.subscribe((termination) =>
        terminations.push(termination),
      );

      rtcMemberships$.next([localRtcMember]);
      vi.setSystemTime(leftAt.getTime() + 30_001);
      const timestamp = Date.now();
      emitTimeline(
        rtcSession,
        makeTerminationEvent({
          roomId: rtcSession.room.roomId,
          sender: alice.userId,
          originServerTs: timestamp,
          content: {
            terminated_by: alice.userId,
            timestamp,
          },
        }),
      );

      expect(terminations).toStrictEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("removes all listeners when its scope ends", () => {
    const { rtcSession } = getBasicRTCSession([local, alice]);
    const scope = testScope();
    const reader = new CallTerminationReader(
      scope,
      rtcSession.asMockedSession(),
      rtcSession.room.client,
    );
    const terminations: unknown[] = [];
    reader.termination$.subscribe((termination) =>
      terminations.push(termination),
    );
    scope.end();

    emitTimeline(
      rtcSession,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
      }),
    );
    rtcSession.room.client.emit(
      MatrixEventEvent.Decrypted,
      makeTerminationEvent({
        roomId: rtcSession.room.roomId,
        sender: alice.userId,
        eventId: "$after-end:example.org",
      }),
    );

    expect(terminations).toStrictEqual([]);
  });

  function makeTerminationEvent({
    roomId,
    sender,
    eventId = `$terminate-${sender}:example.org`,
    type = eventType,
    originServerTs = 12345,
    content = { terminated_by: sender, timestamp: 12345 },
  }: {
    roomId: string;
    sender: string;
    eventId?: string;
    type?: string;
    originServerTs?: number;
    content?: Record<string, unknown>;
  }): MatrixEvent {
    return new MatrixEvent({
      room_id: roomId,
      event_id: eventId,
      sender,
      type,
      origin_server_ts: originServerTs,
      content: encodeContent(content),
    });
  }

  function encodeContent(
    content: Record<string, unknown>,
  ): Record<string, unknown> {
    return eventType === CallTerminationEventType
      ? { [ElementCallTerminateEventType]: content }
      : content;
  }
}
