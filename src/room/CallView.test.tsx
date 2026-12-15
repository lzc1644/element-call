/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// TODO-MULTI-SFU: Restore or discard these tests. The role of CallView has
// changed (it no longer manages the connection to the same extent), so they may
// need extra work to adapt.

import { createLocalMedia } from "@element-hq/matrixrtc-sdk";
import { render, waitFor, screen, act } from "@testing-library/react";
import userEvent, {
  PointerEventsCheckLevel,
} from "@testing-library/user-event";
import { TooltipProvider } from "@vector-im/compound-web";
import { Room as LivekitRoom } from "livekit-client";
import { type MatrixClient, JoinRule } from "matrix-js-sdk";
import { type MatrixRTCSession } from "matrix-js-sdk/lib/matrixrtc";
import { type RelationsContainer } from "matrix-js-sdk/lib/models/relations-container";
import { useState } from "react";
import { type JSX } from "react";
import { BrowserRouter } from "react-router-dom";
import { Subject } from "rxjs";
import { NEVER } from "rxjs";
import {
  beforeEach,
  expect,
  type MockedFunction,
  onTestFinished,
  test,
  vi,
  vitest,
} from "vitest";

import { type CallMatrixBackend } from "../CallMatrixBackend";
import {
  type HostBridge,
  HostBridgeProvider,
  type HostRequest,
  nullHostBridge,
} from "../HostBridge";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { prefetchSounds } from "../soundUtils";
import { constant } from "../state/Behavior";
import { type MediaDevices } from "../state/MediaDevices";
import {
  BackgroundEffectsProvider,
  createAppBackgroundEffects,
} from "../tracks/BackgroundEffectsContext";
import { useAudioContext } from "../useAudioContext";
import { useLocalMedia } from "../useLocalMedia";
import {
  ConnectionLostError,
  MatrixRTCTransportMissingError,
} from "../utils/errors";
import {
  flushPromises,
  mockEmitter,
  mockMatrixRoom,
  mockMatrixRoomMember,
  mockMediaDevices,
  mockRtcMembership,
  MockRTCSession,
  testScope,
} from "../utils/test";
import { type JoinCallData } from "../widget";
import { CallView } from "./CallView";
import { ActiveCall, captureSettings } from "./InCallView";

vi.mock("../soundUtils");
vi.mock("../useAudioContext");
vi.mock("./InCallView");
vi.mock("../useLocalMedia");
const getUserMedia =
  vi.fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>();
vi.mock("react-use-measure", () => ({
  default: (): [() => void, object] => [(): void => {}, {}],
}));

vi.hoisted(
  () =>
    // Use globalThis rather than global because vite-plugin-node-polyfills seems
    // to rewrite global into an import which then interferes with vitest's hoisting
    // which runs before imports.
    (globalThis.ImageData = class MockImageData {
      public data: number[] = [];
    } as unknown as typeof ImageData),
);

const enterRTCSession = vi.hoisted(() => vi.fn(async () => Promise.resolve()));
const leaveRTCSession = vi.hoisted(() =>
  vi.fn(
    async (
      rtcSession: unknown,
      cause: unknown,
      promiseBeforeHangup = Promise.resolve(),
    ) => await promiseBeforeHangup,
  ),
);

// vi.mock("../rtcSessionHelpers", async (importOriginal) => {
//   // TODO: perhaps there is a more elegant way to manage the type import here?
//   // eslint-disable-next-line @typescript-eslint/consistent-type-imports
//   const orig = await importOriginal<typeof import("../rtcSessionHelpers")>();
//   // TODO: leaveRTCSession no longer exists! Tests need adapting.
//   return { ...orig, enterRTCSession, leaveRTCSession };
// });

let playSound: MockedFunction<
  NonNullable<ReturnType<typeof useAudioContext>>["playSound"]
>;
let activeCallInstanceSeed = 0;

const localRtcMember = mockRtcMembership("@carol:example.org", "CCCC");
const carol = mockMatrixRoomMember(localRtcMember);
const roomMembers = new Map([carol].map((p) => [p.userId, p]));

const roomId = "!foo:bar";

beforeEach(() => {
  vi.clearAllMocks();
  getUserMedia.mockReset();
  vi.mocked(useLocalMedia).mockReturnValue(createLocalMedia({ getUserMedia }));
  vi.mocked(captureSettings).mockReturnValue({});
  activeCallInstanceSeed = 0;
  (prefetchSounds as MockedFunction<typeof prefetchSounds>).mockResolvedValue({
    sound: new ArrayBuffer(0),
  });
  playSound = vi.fn();
  (useAudioContext as MockedFunction<typeof useAudioContext>).mockReturnValue({
    playSound,
    playSoundLooping: vi.fn(),
    soundDuration: {},
  });
  // A trivial implementation of Active call to ensure we are testing CallView exclusively here.
  (ActiveCall as MockedFunction<typeof ActiveCall>).mockImplementation(
    ({ onLeft: onLeave }) => {
      const [instanceId] = useState(() => ++activeCallInstanceSeed);
      const [connectionLost, setConnectionLost] = useState(false);
      if (connectionLost) throw new ConnectionLostError();
      return (
        <div>
          <div data-testid="active_call_instance">{instanceId}</div>
          <button onClick={() => onLeave("user")}>Leave</button>
          <button onClick={() => onLeave("allOthersLeft")}>
            SimulateOtherLeft
          </button>
          <button onClick={() => onLeave("error")}>SimulateErrorLeft</button>
          <button onClick={() => setConnectionLost(true)}>
            Lose connection
          </button>
        </div>
      );
    },
  );
});

async function createCallView(
  hostBridge: HostBridge,
  joined = true,
  options: {
    /** Wait for the host to say when to join, rather than joining at once. */
    preload?: boolean;
    mediaDevices?: MediaDevices;
  } = {},
): Promise<
  ReturnType<typeof render> & {
    rtcSession: MatrixRTCSession;
    refresh: () => void;
  }
> {
  const client = {
    ...mockEmitter(),
    getUser: () => null,
    getUserId: () => localRtcMember.userId,
    getDeviceId: () => localRtcMember.deviceId,
    getRoom: (rId) => (rId === roomId ? room : null),
    doesServerSupportUnstableFeature: vi.fn().mockResolvedValue(true),
  } as Partial<MatrixClient> as MatrixClient;
  const room = mockMatrixRoom({
    relations: {
      getChildEventsForEvent: () =>
        vi.mocked({
          getRelations: () => [],
        }),
    } as unknown as RelationsContainer,
    client,
    roomId,
    getMember: (userId) => roomMembers.get(userId) ?? null,
    getMembersWithMembership: () => [carol],
    getMxcAvatarUrl: () => null,
    getJoinRule: () => JoinRule.Invite,
  });
  const rtcSession = new MockRTCSession(room, []).withMemberships(
    constant([localRtcMember]),
  );
  rtcSession.joined = joined;
  const renderCallView = (): JSX.Element => (
    <BrowserRouter>
      <HostBridgeProvider value={hostBridge}>
        <TooltipProvider>
          <MediaDevicesContext
            value={options.mediaDevices ?? mockMediaDevices({})}
          >
            <BackgroundEffectsProvider
              effects={createAppBackgroundEffects(testScope())}
            >
              <CallView
                backend={
                  {
                    ...client,
                    ...room,
                    clientEmitter: client,
                    roomEmitter: room,
                  } as unknown as CallMatrixBackend
                }
                isPasswordlessUser={false}
                confineToRoom={false}
                preload={options.preload ?? false}
                // Straight into the (mocked) call, past the lobby
                skipLobby
                rtcSession={rtcSession.asMockedSession()}
              />
            </BackgroundEffectsProvider>
          </MediaDevicesContext>
        </TooltipProvider>
      </HostBridgeProvider>
    </BrowserRouter>
  );
  const result = render(renderCallView());
  // Let the homeserver capability check resolve, which the call waits for
  await act(flushPromises);
  return {
    ...result,
    rtcSession: rtcSession.asMockedSession(),
    refresh: () => result.rerender(renderCallView()),
  };
}

test("waits for media permission before entering a call without a lobby", async () => {
  const permission = Promise.withResolvers<MediaStream>();
  getUserMedia.mockReturnValue(permission.promise);
  const hostBridge: HostBridge = {
    ...nullHostBridge,
    allowJoinUnmutedViaIntent: true,
  };
  const mediaDevices = mockMediaDevices({
    audioInput: {
      available$: constant(
        new Map([
          ["microphone", { type: "name" as const, name: "Microphone" }],
        ]),
      ),
      selected$: constant({
        id: "microphone",
        hardwareDeviceChange$: NEVER,
      }),
      select: vi.fn(),
    },
  });

  await createCallView(hostBridge, false, { mediaDevices });
  await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  expect(screen.queryByText("Leave")).toBeNull();

  const track = {
    kind: "audio",
    id: "microphone-track",
    label: "Microphone",
    getSettings: () => ({ deviceId: "microphone" }),
    stop: vi.fn(),
  } as unknown as MediaStreamTrack;
  await act(async () => {
    permission.resolve({ getTracks: () => [track] } as MediaStream);
    await flushPromises();
  });

  await waitFor(() => expect(screen.getByText("Leave")).toBeInTheDocument());
  const joinedMedia = vi.mocked(ActiveCall).mock.calls.at(-1)![0].media;
  expect(joinedMedia.tracks$.value[0].id).toBe(track.id);
  expect(getUserMedia).toHaveBeenCalledOnce();
});

test("enters a direct call muted after media permission is rejected", async () => {
  const permission = Promise.withResolvers<MediaStream>();
  getUserMedia.mockReturnValue(permission.promise);
  const hostBridge: HostBridge = {
    ...nullHostBridge,
    allowJoinUnmutedViaIntent: true,
  };
  const mediaDevices = mockMediaDevices({
    audioInput: {
      available$: constant(
        new Map([
          ["microphone", { type: "name" as const, name: "Microphone" }],
        ]),
      ),
      selected$: constant({
        id: "microphone",
        hardwareDeviceChange$: NEVER,
      }),
      select: vi.fn(),
    },
  });

  await createCallView(hostBridge, false, { mediaDevices });
  await flushPromises();
  expect(screen.queryByText("Leave")).toBeNull();

  await act(async () => {
    permission.reject(new Error("Permission denied"));
    await flushPromises();
  });

  await waitFor(() => expect(screen.getByText("Leave")).toBeInTheDocument());
  const { muteStates } = vi.mocked(ActiveCall).mock.calls.at(-1)![0];
  expect(muteStates.audio.enabled$.value).toBe(false);
  expect(muteStates.video.enabled$.value).toBe(false);
  expect(getUserMedia).toHaveBeenCalledOnce();
});

test("does not request media before entering a fully muted direct call", async () => {
  await createCallView(nullHostBridge, false);

  await waitFor(() => expect(screen.getByText("Leave")).toBeInTheDocument());
  expect(getUserMedia).not.toHaveBeenCalled();
});

test.skip("CallView plays a leave sound asynchronously in SPA mode", async () => {
  const user = userEvent.setup();
  const { getByText, rtcSession } = await createCallView(nullHostBridge);
  const leaveButton = getByText("Leave");
  await user.click(leaveButton);
  expect(playSound).toHaveBeenCalledWith("left");
  expect(leaveRTCSession).toHaveBeenCalledWith(
    rtcSession,
    "user",
    expect.any(Promise),
  );
  expect(leaveRTCSession).toHaveBeenCalledOnce();
  // Ensure that the playSound promise resolves within this test to avoid
  // impacting the results of other tests
  await waitFor(() => expect(leaveRTCSession).toHaveResolved());
});

test.skip("CallView plays a leave sound synchronously in widget mode", async () => {
  const user = userEvent.setup();
  const hostBridge: HostBridge = { ...nullHostBridge, close: vi.fn() };
  let resolvePlaySound: () => void;
  playSound = vi
    .fn()
    .mockReturnValue(
      new Promise<void>((resolve) => (resolvePlaySound = resolve)),
    );
  (useAudioContext as MockedFunction<typeof useAudioContext>).mockReturnValue({
    playSound,
    playSoundLooping: vitest.fn(),
    soundDuration: {},
  });

  const { getByText, rtcSession } = await createCallView(hostBridge);
  const leaveButton = getByText("Leave");
  await user.click(leaveButton);
  await flushPromises();
  expect(leaveRTCSession).not.toHaveResolved();
  resolvePlaySound!();
  await flushPromises();

  expect(playSound).toHaveBeenCalledWith("left");
  expect(leaveRTCSession).toHaveBeenCalledWith(
    rtcSession,
    "user",
    expect.any(Promise),
  );
  expect(leaveRTCSession).toHaveBeenCalledOnce();
});

test("Should ask the host to close when all other left and play a sound", async () => {
  const user = userEvent.setup();
  const close = vi.fn().mockResolvedValue(undefined);
  const hostBridge: HostBridge = {
    ...nullHostBridge,
    setAlwaysOnScreen: vi.fn().mockResolvedValue(undefined),
    close,
  };
  const resolvePlaySound = Promise.withResolvers<void>();
  playSound = vi.fn().mockReturnValue(resolvePlaySound.promise);
  (useAudioContext as MockedFunction<typeof useAudioContext>).mockReturnValue({
    playSound,
    playSoundLooping: vitest.fn(),
    soundDuration: {},
  });

  const { getByText } = await createCallView(hostBridge);
  const leaveButton = getByText("SimulateOtherLeft");
  await user.click(leaveButton);
  await flushPromises();
  expect(close).not.toHaveBeenCalled();
  resolvePlaySound.resolve();

  expect(playSound).toHaveBeenCalledWith("left", 0);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
}, 80000);

test("Waits for the host to say when to join, when preloaded", async () => {
  // Nothing to match device names against; the host names none anyway
  vi.spyOn(LivekitRoom, "getLocalDevices").mockResolvedValue([]);
  const join$ = new Subject<HostRequest<JoinCallData>>();
  const hostBridge: HostBridge = { ...nullHostBridge, join$ };

  await createCallView(hostBridge, false, { preload: true });
  await flushPromises();
  // Past the lobby, but not in the call: the host has not asked yet
  expect(screen.queryByText("Leave")).toBeNull();

  const reply = vi.fn();
  act(() =>
    join$.next({ data: { audioInput: null, videoInput: null }, reply }),
  );
  // Then in the call, and the host told so
  await waitFor(() => expect(reply).toHaveBeenCalledOnce());
  expect(screen.getByText("Leave")).toBeInTheDocument();
});

test("Should not ask the host to close when auto leave due to error", async () => {
  const user = userEvent.setup();

  const close = vi.fn().mockResolvedValue(undefined);
  const setAlwaysOnScreen = vi.fn().mockResolvedValue(undefined);
  const hostBridge: HostBridge = {
    ...nullHostBridge,
    setAlwaysOnScreen,
    close,
  };

  const { getByText } = await createCallView(hostBridge);
  const leaveButton = getByText("SimulateErrorLeft");
  await user.click(leaveButton);
  await flushPromises();

  // When onLeft is called, we first set always on screen to false
  await waitFor(() => expect(setAlwaysOnScreen).toHaveBeenCalledWith(false));
  await flushPromises();
  // But then we do not ask to be closed automatically
  expect(close).not.toHaveBeenCalled();
});

test.skip("CallView leaves the session when an error occurs", async () => {
  (ActiveCall as MockedFunction<typeof ActiveCall>).mockImplementation(() => {
    const [error, setError] = useState<Error | null>(null);
    if (error !== null) throw error;
    return (
      <div>
        <button onClick={() => setError(new Error())}>Panic!</button>
      </div>
    );
  });
  const user = userEvent.setup();
  const { rtcSession } = await createCallView(nullHostBridge);
  await user.click(screen.getByRole("button", { name: "Panic!" }));
  screen.getByText("Something went wrong");
  expect(leaveRTCSession).toHaveBeenCalledWith(
    rtcSession,
    "error",
    expect.any(Promise),
  );
});

test.skip("CallView shows errors that occur during joining", async () => {
  const user = userEvent.setup();
  // This should not mock this error that deep. it should only mock the CallViewModel.
  enterRTCSession.mockRejectedValue(new MatrixRTCTransportMissingError(""));
  onTestFinished(() => {
    enterRTCSession.mockReset();
  });
  await createCallView(nullHostBridge, false);
  await user.click(screen.getByRole("button", { name: "Join call" }));
  screen.getByText("Call is not supported");
});

test("automatically reconnects three times, then lets the user reconnect and resets the budget", async () => {
  const user = userEvent.setup({
    pointerEventsCheck: PointerEventsCheckLevel.Never,
  });
  await createCallView(nullHostBridge);

  for (const instance of ["2", "3", "4"]) {
    await user.click(
      await screen.findByRole("button", { name: "Lose connection" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("active_call_instance")).toHaveTextContent(
        instance,
      ),
    );
  }

  await user.click(screen.getByRole("button", { name: "Lose connection" }));
  await screen.findByText("Connection lost");
  expect(playSound).not.toHaveBeenCalled();
  await act(async () =>
    user.click(screen.getByRole("button", { name: "Reconnect" })),
  );
  await waitFor(() =>
    expect(screen.getByTestId("active_call_instance")).toHaveTextContent("5"),
  );

  await user.click(screen.getByRole("button", { name: "Lose connection" }));
  await waitFor(() =>
    expect(screen.getByTestId("active_call_instance")).toHaveTextContent("6"),
  );
  expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
});
