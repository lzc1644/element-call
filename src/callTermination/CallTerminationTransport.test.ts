/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  createRoomWidgetClient,
  EventStatus,
  type IEvent,
  type IRoomTimelineData,
  type MatrixClient,
  MatrixEvent,
  RoomEvent as MatrixRoomEvent,
  type Room as MatrixRoom,
} from "matrix-js-sdk";
import {
  type ISendEventFromWidgetRequestData,
  type IWidgetApiRequestData,
  type IWidgetApiResponseData,
  WidgetApi,
  type WidgetApiAction,
  WidgetApiFromWidgetAction,
  WidgetApiToWidgetAction,
} from "matrix-widget-api";
import {
  createRTCSlot,
  createSdkMatrixBackend,
  E2eeType,
} from "@element-hq/matrixrtc-sdk";
import { expect, onTestFinished, test, vi } from "vitest";

import {
  CallTerminationEventType,
  createCallTerminationContent,
  ElementCallTerminateEventType,
  isCallTerminationEvent,
  parseCallTerminationEvent,
} from ".";
import {
  CALL_CONTROL_KEY,
  callControlMember,
  createCallModeration,
} from "./CallModeration";
import { CallTerminationReader } from "./CallTerminationReader";
import {
  localRtcMember,
  localRtcMemberDevice2,
  aliceRtcMember,
  alice,
  local,
} from "../utils/test-fixtures";
import { MockRTCSession, mockRtcMembership, testScope } from "../utils/test";
import { getBasicRTCSession } from "../utils/test-viewmodel";
import { ReactionsReader } from "../reactions/ReactionsReader";

// The native Rust SDK grants this call-event type, NOT arbitrary requested types.
// get_element_call_required_permissions: matrix-sdk-ffi/src/widget.rs.
const nativeCallEventTypes = new Set(["io.element.call.reaction"]);

test("native widget rejects the old custom type but sends the shared envelope to a web participant", async () => {
  const { client, room, sentEvents, requests } =
    await createNativeWidgetClient();
  await expect(
    client.sendEvent(
      room.roomId,
      ElementCallTerminateEventType,
      {
        terminated_by: localRtcMember.userId,
        timestamp: Date.now(),
      },
      "legacy",
    ),
  ).rejects.toThrow("Not allowed to send event");
  client.cancelPendingEvent(room.getEventForTxnId("legacy")!);

  await client.sendEvent(
    room.roomId,
    CallTerminationEventType,
    createCallTerminationContent(localRtcMember.userId),
    "termination",
  );
  // Exercise WidgetApi's real request assembly: native hosts must see a normal
  // message-like send, without state_key, delay or sticky-event options.
  expect(requests.at(-1)).toEqual({
    type: CallTerminationEventType,
    content: sentEvents[0].content,
    room_id: room.roomId,
  });
  expect(room.getEventForTxnId("termination")?.status).toBe(EventStatus.SENT);
  expect(sentEvents).toHaveLength(1);
  expect(sentEvents[0].type).toBe("io.element.call.reaction");

  const { rtcSession } = getBasicRTCSession([local, alice]);
  const reader = new CallTerminationReader(
    testScope(),
    rtcSession.asMockedSession(),
    rtcSession.room.client,
  );
  const onTermination = vi.fn();
  reader.termination$.subscribe(onTermination);
  const event = new MatrixEvent({
    ...sentEvents[0],
    room_id: rtcSession.room.roomId,
  });
  rtcSession.room.emit(
    MatrixRoomEvent.Timeline,
    event,
    rtcSession.room,
    false,
    false,
    {
      liveEvent: true,
    } as IRoomTimelineData,
  );
  expect(onTermination).toHaveBeenCalledExactlyOnceWith({
    terminatedBy: localRtcMember.userId,
    reason: undefined,
    timestamp: expect.any(Number),
  });
});

test.each([aliceRtcMember.userId, localRtcMember.userId])(
  "web termination from %s reaches a native widget through the SDK live timeline",
  async (sender) => {
    const { client, room, receive } = await createNativeWidgetClient();
    const rtcSession = new MockRTCSession(room, [
      localRtcMember,
      localRtcMemberDevice2,
      aliceRtcMember,
    ]);
    const scope = testScope();
    const reader = new CallTerminationReader(
      scope,
      rtcSession.asMockedSession(),
      client,
    );
    const slot = createRTCSlot(
      scope,
      createSdkMatrixBackend(client, room),
      { encryptionSystem: { kind: E2eeType.NONE } },
      rtcSession.asMockedSession(),
    );
    const reactions = new ReactionsReader(scope, slot.members$, room, client);
    const onTermination = vi.fn();
    const onReaction = vi.fn();
    reader.termination$.subscribe(onTermination);
    reactions.reactions$.subscribe(onReaction);
    const event = {
      room_id: room.roomId,
      event_id: "$web-termination:example.org",
      origin_server_ts: Date.now(),
      sender,
      type: CallTerminationEventType,
      content: createCallTerminationContent(sender),
    };

    expect(
      await receive({ ...event, type: ElementCallTerminateEventType }),
    ).toBe(false);
    expect(onTermination).not.toHaveBeenCalled();
    expect(await receive(event)).toBe(true);
    expect(onTermination).toHaveBeenCalledExactlyOnceWith({
      terminatedBy: sender,
      reason: undefined,
      timestamp: expect.any(Number),
    });
    // The control envelope neither adds a visible emoji nor starts a reaction sound.
    expect(onReaction).toHaveBeenCalledExactlyOnceWith({});
  },
);

test("directed controls use no new widget capability and do not look like termination or a reaction", async () => {
  const { client, room, receive, sentEvents } =
    await createNativeWidgetClient();
  const localMembership = mockRtcMembership(
    localRtcMemberDevice2.userId,
    localRtcMemberDevice2.deviceId,
    { membership: { created_ts: 1_000 } },
  );
  const remoteMembership = mockRtcMembership(
    aliceRtcMember.userId,
    aliceRtcMember.deviceId,
    { membership: { created_ts: 2_000 } },
  );
  const rtcSession = new MockRTCSession(room, [
    localMembership,
    remoteMembership,
  ]);
  const scope = testScope();
  const reader = new CallTerminationReader(
    scope,
    rtcSession.asMockedSession(),
    client,
  );
  const slot = createRTCSlot(
    scope,
    createSdkMatrixBackend(client, room),
    { encryptionSystem: { kind: E2eeType.NONE } },
    rtcSession.asMockedSession(),
  );
  const reactions = new ReactionsReader(scope, slot.members$, room, client);
  const termination = vi.fn();
  const reaction = vi.fn();
  reader.termination$.subscribe(termination);
  reactions.reactions$.subscribe(reaction);

  const localDevice = callControlMember(
    localMembership.userId,
    localMembership.deviceId,
    localMembership.memberId,
    localMembership.createdTs(),
  );
  const remoteDevice = callControlMember(
    remoteMembership.userId,
    remoteMembership.deviceId,
    remoteMembership.memberId,
    remoteMembership.createdTs(),
  );
  const mute = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
  const remove = vi.fn();
  const controls = createCallModeration({
    local: () => localDevice,
    members: () => [localDevice, remoteDevice],
    send: async (content) =>
      await client.sendEvent(room.roomId, CallTerminationEventType, content),
    mute,
    remove,
  });
  scope.onEnd(() => controls.dispose());
  reader.moderation$.subscribe(({ content, sender, requiresConfirmation }) => {
    void controls.receive(content, sender, requiresConfirmation);
  });
  let nextId = 0;
  const fromPeer = async (content: IEvent["content"]): Promise<boolean> =>
    await receive({
      room_id: room.roomId,
      event_id: `$directed-${++nextId}:example.org`,
      origin_server_ts: 10_000,
      sender: remoteDevice.user_id,
      type: CallTerminationEventType,
      content,
    });
  const peerControls = createCallModeration({
    local: () => remoteDevice,
    members: () => [localDevice, remoteDevice],
    send: fromPeer,
    mute: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    remove: () => {},
  });
  scope.onEnd(() => peerControls.dispose());
  await fromPeer({
    [CALL_CONTROL_KEY]: {
      id: "old-request",
      from: remoteDevice,
      to: localDevice,
      kind: "request",
      action: "mute",
    },
  });
  await vi.waitFor(() => expect(sentEvents).toHaveLength(1));
  expect(sentEvents[0].content?.[CALL_CONTROL_KEY]).toMatchObject({
    id: "old-request",
    kind: "challenge",
  });
  await peerControls.receive(
    sentEvents[0].content?.[CALL_CONTROL_KEY],
    localDevice.user_id,
    true,
  );
  expect(nextId).toBe(1);
  expect(mute).not.toHaveBeenCalled();

  const incoming = peerControls.request(localDevice, "mute");
  await vi.waitFor(() => expect(sentEvents).toHaveLength(2));
  expect(mute).not.toHaveBeenCalled();
  expect(sentEvents[1].content?.[CALL_CONTROL_KEY]).toMatchObject({
    kind: "challenge",
    nonce: expect.any(String),
  });
  await peerControls.receive(
    sentEvents[1].content?.[CALL_CONTROL_KEY],
    localDevice.user_id,
    true,
  );
  await vi.waitFor(() => expect(sentEvents).toHaveLength(3));
  expect(mute).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  expect(sentEvents[2]).toMatchObject({
    type: CallTerminationEventType,
    content: {
      [CALL_CONTROL_KEY]: {
        id: expect.any(String),
        kind: "response",
        from: localDevice,
        to: remoteDevice,
        result: "ok",
      },
    },
  });
  await peerControls.receive(
    sentEvents[2].content?.[CALL_CONTROL_KEY],
    localDevice.user_id,
    true,
  );
  expect(await incoming).toBeNull();
  expect(termination).not.toHaveBeenCalled();
  expect(reaction).toHaveBeenCalledExactlyOnceWith({});

  const outbound = controls.request(remoteDevice, "remove");
  await vi.waitFor(() => expect(sentEvents).toHaveLength(4));
  const content = sentEvents[3].content?.[CALL_CONTROL_KEY] as { id: string };
  expect(
    await fromPeer({
      [CALL_CONTROL_KEY]: {
        id: content.id,
        kind: "response",
        from: remoteDevice,
        to: localDevice,
        result: "ok",
      },
    }),
  ).toBe(true);
  expect(await outbound).toBeNull();
});

test.each([
  { emoji: "👍", name: "thumbsup" },
  { terminated_by: localRtcMember.userId, timestamp: 12345 },
  { [ElementCallTerminateEventType]: null },
  { [ElementCallTerminateEventType]: "invalid" },
  {
    [ElementCallTerminateEventType]: {
      terminated_by: "@forged:example.org",
      timestamp: 12345,
    },
  },
])(
  "ordinary or malformed call-event content cannot terminate: %j",
  (content) => {
    const event = new MatrixEvent({
      type: CallTerminationEventType,
      event_id: "$event",
      sender: localRtcMember.userId,
      origin_server_ts: 12345,
      content,
    });
    expect(parseCallTerminationEvent(event)).toBeUndefined();
  },
);

test("only the explicit namespace identifies a termination on the call-event transport", () => {
  const event = new MatrixEvent({
    type: CallTerminationEventType,
    content: { emoji: "👍" },
  });
  expect(isCallTerminationEvent(event)).toBe(false);
  event.event.content = createCallTerminationContent(localRtcMember.userId);
  expect(isCallTerminationEvent(event)).toBe(true);
  event.event.type = "m.room.message";
  expect(isCallTerminationEvent(event)).toBe(false);
});

async function createNativeWidgetClient(): Promise<{
  client: MatrixClient;
  room: MatrixRoom;
  sentEvents: Partial<IEvent>[];
  requests: ISendEventFromWidgetRequestData[];
  receive: (event: Partial<IEvent>) => Promise<boolean>;
}> {
  const roomId = "!native-call:example.org";
  const api = new WidgetApi("native-widget", "https://host.example.org");
  const sentEvents: Partial<IEvent>[] = [];
  const requests: ISendEventFromWidgetRequestData[] = [];
  vi.spyOn(api, "start").mockImplementation(() => {
    api.emit("ready");
  });
  vi.spyOn(api, "getClientVersions").mockResolvedValue([]);
  vi.spyOn(api.transport, "reply").mockImplementation(() => {});
  vi.spyOn(api.transport, "send").mockImplementation(
    async <T extends IWidgetApiRequestData, R extends IWidgetApiResponseData>(
      action: WidgetApiAction,
      data: T,
    ): Promise<R> => {
      expect(action).toBe(WidgetApiFromWidgetAction.SendEvent);
      // The generic transport boundary is narrowed to send_event above.
      const request = data as unknown as ISendEventFromWidgetRequestData;
      requests.push(request);
      if (!nativeCallEventTypes.has(request.type))
        throw new Error("Not allowed to send event");
      const event_id = `$native-${sentEvents.length}:example.org`;
      sentEvents.push({
        room_id: roomId,
        event_id,
        sender: localRtcMember.userId,
        origin_server_ts: Date.now(),
        type: request.type,
        content: request.content as IEvent["content"],
      });
      // Rust serializes the absent optional delay_id as null, not undefined.
      const response: IWidgetApiResponseData = {
        room_id: roomId,
        event_id,
        delay_id: null,
      };
      await Promise.resolve();
      return response as R;
    },
  );
  const client = createRoomWidgetClient(
    api,
    {
      // Even explicitly requesting the old type cannot make the host grant it.
      sendEvent: [CallTerminationEventType, ElementCallTerminateEventType],
      receiveEvent: [CallTerminationEventType, ElementCallTerminateEventType],
    },
    roomId,
    {
      baseUrl: "https://matrix.example.org",
      userId: localRtcMember.userId,
      deviceId: localRtcMemberDevice2.deviceId,
      timelineSupport: true,
    },
    false,
  );
  await client.startClient({ clientWellKnownPollPeriod: 0 });
  onTestFinished(() => client.stopClient());
  const room = client.getRoom(roomId)!;

  async function receive(event: Partial<IEvent>): Promise<boolean> {
    if (!nativeCallEventTypes.has(event.type!)) return false;
    const acknowledged = Promise.withResolvers<void>();
    vi.mocked(api.transport.reply).mockImplementationOnce(() =>
      acknowledged.resolve(),
    );
    api.emit(
      `action:${WidgetApiToWidgetAction.SendEvent}`,
      new CustomEvent("send_event", {
        cancelable: true,
        detail: { data: event },
      }),
    );
    await acknowledged.promise;
    return true;
  }

  return { client, room, sentEvents, requests, receive };
}
