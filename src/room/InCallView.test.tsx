/*
Copyright 2025 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type * as MatrixRTCSdk from "@element-hq/matrixrtc-sdk";
import {
  constant,
  MatrixRTCMode,
  type RTCSlot,
} from "@element-hq/matrixrtc-sdk";
import { type Behavior } from "@element-hq/matrixrtc-sdk";
import { act, render, type RenderResult } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@vector-im/compound-web";
import { type CallMembership } from "matrix-js-sdk/lib/matrixrtc";
import { BrowserRouter } from "react-router-dom";
import useMeasure from "react-use-measure";
import { BehaviorSubject, NEVER } from "rxjs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockedFunction,
  vi,
} from "vitest";

import { AppBar } from "../AppBar";
import { E2eeType } from "../e2ee/e2eeType";
import { useRoomEncryptionSystem } from "../e2ee/sharedKeyManagement";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { ReactionsSenderProvider } from "../reactions/useReactionsSender";
import { RootElementProvider } from "../RootElementContext";
import {
  type CallViewModel,
  type CallViewModelOptions,
} from "../state/CallViewModel/CallViewModel";
import { type MediaDevices as ECMediaDevices } from "../state/MediaDevices";
import { SpotlightTile } from "../tile/SpotlightTile";
import {
  BackgroundEffectsProvider,
  createAppBackgroundEffects,
} from "../tracks/BackgroundEffectsContext";
import { MemberAudioRenderer } from "../tracks/MemberAudioRenderer";
import { getUrlParams } from "../UrlParams";
import {
  mockConfig,
  mockMediaDevices,
  mockMuteStates,
  mockRtcMembership,
  mockRTCSlot,
  mockRTCMember,
  testScope,
} from "../utils/test";
import { alice, local, aliceRtcMember } from "../utils/test-fixtures";
import {
  bobRtcMember,
  localRtcMember as localFixtureRtcMember,
} from "../utils/test-fixtures";
import {
  getBasicCallViewModelEnvironment,
  getBasicRTCSession,
} from "../utils/test-viewmodel";
import { initializeWidget } from "../widget";
import { ActiveCall, InCallView, rtcParticipationOptions } from "./InCallView";
import styles from "./InCallView.module.css";
import { type MatrixInfo } from "./VideoPreview";

initializeWidget();
vi.hoisted(
  () =>
    // Use globalThis rather than global because vite-plugin-node-polyfills seems
    // to rewrite global into an import which then interferes with vitest's hoisting
    // which runs before imports.
    (globalThis.ImageData = class MockImageData {
      public data: number[] = [];
    } as unknown as typeof ImageData),
);

vi.mock("../soundUtils");
vi.mock("../useAudioContext");
vi.mock("../tile/GridTile");
vi.mock("../tile/SpotlightTile");
vi.mock("../e2ee/sharedKeyManagement");
vi.mock("../tracks/MemberAudioRenderer");
vi.mock("react-use-measure", () => ({
  default: vi.fn(() => [(): void => {}, {}]),
}));

const localRtcMember = mockRtcMembership("@carol:example.org", "CCCC");

const matrixInfo = {
  userId: "",
  displayName: "",
  avatarUrl: "",
  roomId: "",
  roomName: "",
  roomAvatar: null,
  e2eeSystem: { kind: E2eeType.NONE },
} satisfies MatrixInfo;

let useRoomEncryptionSystemMock: MockedFunction<typeof useRoomEncryptionSystem>;

function pointerEvent(
  type: string,
  pointerType: "mouse" | "touch",
  relatedTarget?: EventTarget,
): Event {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  if (relatedTarget !== undefined) {
    Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
  }
  return event;
}

// The view is what these tests are about, so the slot is a stand-in
function mockSlot(roomId: string): RTCSlot {
  return mockRTCSlot(testScope(), {
    roomId,
    localMember$: constant(
      mockRTCMember(true, {
        membership: localRtcMember,
        tracks$: constant([]),
      }),
    ),
    remoteMembers$: constant([
      mockRTCMember(false, {
        membership: aliceRtcMember,
        tracks$: constant([]),
      }),
    ]),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useMeasure).mockReturnValue([
    (): void => {},
    {} as ReturnType<typeof useMeasure>[1],
    (): void => {},
  ]);

  // MemberAudioRenderer is tested separately.
  (
    MemberAudioRenderer as MockedFunction<typeof MemberAudioRenderer>
  ).mockImplementation(() => <div>mocked: MemberAudioRenderer</div>);
  useRoomEncryptionSystemMock =
    useRoomEncryptionSystem as typeof useRoomEncryptionSystemMock;
  useRoomEncryptionSystemMock.mockReturnValue({ kind: E2eeType.NONE });
});
interface CreateInCallViewArgs {
  mediaDevices?: ECMediaDevices;
  initialRtcMemberships?: CallMembership[];
  callViewModelOptions?: Partial<CallViewModelOptions>;
  viewSize$?: Behavior<{ width: number; height: number }>;
  /** If true, wraps the rendered tree in an AppBar provider */
  withAppBar?: boolean;
  root?: HTMLElement;
  footerVisibility$?: BehaviorSubject<boolean>;
}
function createInCallView(args: CreateInCallViewArgs = {}): RenderResult & {
  vm: CallViewModel;
} {
  const mediaDevices = args.mediaDevices ?? mockMediaDevices({});
  const muteState = mockMuteStates();
  const { vm, footerVm, developerSettingsVm, matrixRoom, client } =
    getBasicCallViewModelEnvironment(
      [local, alice],
      args.initialRtcMemberships,
      mediaDevices,
      args.callViewModelOptions,
      args.viewSize$,
    );

  const inCallView = (
    <InCallView
      client={client}
      muteStates={muteState}
      vm={vm}
      footerVm={{
        ...footerVm,
        showFooter$: args.footerVisibility$ ?? footerVm.showFooter$,
      }}
      developerSettingsVm={developerSettingsVm}
      matrixInfo={matrixInfo}
      matrixRoom={matrixRoom}
      onShareClick={null}
    />
  );

  const content = args.withAppBar ? <AppBar>{inCallView}</AppBar> : inCallView;

  const renderResult = render(
    <BrowserRouter>
      <MediaDevicesContext value={mediaDevices}>
        <ReactionsSenderProvider vm={vm} room={matrixRoom} client={client}>
          <TooltipProvider>
            <RootElementProvider value={args.root ?? null}>
              {content}
            </RootElementProvider>
          </TooltipProvider>
        </ReactionsSenderProvider>
      </MediaDevicesContext>
    </BrowserRouter>,
  );
  return {
    ...renderResult,
    vm,
  };
}

describe("InCallView", () => {
  describe("rendering", () => {
    it("renders", () => {
      const { container } = createInCallView();
      expect(container).toMatchSnapshot();
    });

    it("renders the PiP tile in the media area when the host shrinks the call", () => {
      const viewSize$ = new BehaviorSubject({ width: 1000, height: 800 });
      vi.mocked(SpotlightTile).mockImplementation(({ className }) => (
        <div className={className} data-testid="pip-tile" />
      ));
      try {
        const { vm, container, getByTestId, queryByTestId } = createInCallView({
          viewSize$,
        });
        const call = container.querySelector("[data-layout]")!;
        expect(call).not.toHaveAttribute("data-layout", "pip");

        for (let cycle = 0; cycle < 2; cycle++) {
          act(() => viewSize$.next({ width: 300, height: 300 }));
          expect(call).toHaveAttribute("data-layout", "pip");
          expect(call.querySelector(`.${styles.media} > .${styles.tile}`)).toBe(
            getByTestId("pip-tile"),
          );
          expect(call.querySelector(`.${styles.fixedGrid}`)).toBeNull();
          const layout = vm.layout$.value;
          expect(layout.type).toBe("pip");
          if (layout.type !== "pip") throw new Error("Expected PiP layout");
          expect(vi.mocked(SpotlightTile).mock.lastCall![0]).toMatchObject({
            vm: layout.spotlight,
            expanded: true,
            showIndicators: false,
          });

          act(() => viewSize$.next({ width: 1000, height: 800 }));
          expect(call).not.toHaveAttribute("data-layout", "pip");
          expect(queryByTestId("pip-tile")).not.toBeInTheDocument();
          expect(call.querySelector(`.${styles.fixedGrid}`)).not.toBeNull();
        }
      } finally {
        vi.mocked(SpotlightTile).mockReset();
      }
    });
  });

  describe("floating footer scroll clearance", () => {
    it.each(["android", "ios", "desktop"])(
      "%s exposes requested footer visibility without losing measured focus clearance",
      (platform) => {
        vi.mocked(useMeasure).mockReturnValue([
          (): void => {},
          { width: 390, height: 80 } as ReturnType<typeof useMeasure>[1],
          (): void => {},
        ]);
        const root = document.createElement("div");
        root.dataset.platform = platform;
        const footerVisibility$ = new BehaviorSubject(true);
        const { container } = createInCallView({
          root,
          footerVisibility$,
          initialRtcMemberships: [
            localFixtureRtcMember,
            aliceRtcMember,
            bobRtcMember,
          ],
        });
        const media = container.querySelector(
          `.${styles.media}`,
        ) as HTMLElement;
        expect(media.style.getPropertyValue("--call-footer-height")).toBe(
          "80px",
        );
        const footer = container.querySelector(
          '[data-testid="footer-container"]',
        )!;
        expect(footer).toHaveAttribute("data-controls-visible", "true");
        act(() => footerVisibility$.next(false));
        expect(footer).toHaveAttribute("data-controls-visible", "false");
        expect(media.style.getPropertyValue("--call-footer-height")).toBe(
          "80px",
        );
        act(() => footerVisibility$.next(true));
        expect(footer).toHaveAttribute("data-controls-visible", "true");
        expect(media.style.getPropertyValue("--call-footer-height")).toBe(
          "80px",
        );
      },
    );
  });

  describe("member visibility", () => {
    it("keeps the media layers mounted when members are hidden and restored", () => {
      const { vm, container } = createInCallView();
      const call = container.querySelector("[data-layout]")!;
      const fixed = call.querySelector(`.${styles.fixedGrid}`);
      const scrolling = call.querySelector(`.${styles.scrollingGrid}`);

      expect(call).toHaveAttribute("data-members-hidden", "false");
      act(() => vm.layoutSwitchVm$.value!.setLayout("spotlight"));
      const initial = vm.layout$.value;
      expect(initial.type).toBe("spotlight-landscape");

      for (let cycle = 0; cycle < 2; cycle++) {
        act(() => vm.toggleSpotlightExpanded$.value!());
        expect(call).toHaveAttribute("data-layout", "spotlight-expanded");
        expect(call).toHaveAttribute("data-members-hidden", "true");
        const hidden = vm.layout$.value;
        if (
          initial.type === "spotlight-landscape" &&
          hidden.type === "spotlight-expanded"
        )
          expect(hidden.spotlight).toBe(initial.spotlight.vm);
        expect(call.querySelector(`.${styles.fixedGrid}`)).toBe(fixed);
        expect(call.querySelector(`.${styles.scrollingGrid}`)).toBe(scrolling);

        act(() => vm.toggleSpotlightExpanded$.value!());
        expect(call).toHaveAttribute("data-members-hidden", "false");
        expect(call).toHaveAttribute("data-layout", "spotlight-landscape");
        expect(call.querySelector(`.${styles.fixedGrid}`)).toBe(fixed);
        expect(call.querySelector(`.${styles.scrollingGrid}`)).toBe(scrolling);
      }
    });

    it("does not hide the automatic PiP in a flat call", () => {
      const { vm, container } = createInCallView({
        initialRtcMemberships: [
          localFixtureRtcMember,
          aliceRtcMember,
          bobRtcMember,
        ],
        viewSize$: constant({ width: 1000, height: 500 }),
      });
      act(() => vm.layoutSwitchVm$.value!.setLayout("spotlight"));
      const call = container.querySelector("[data-layout]")!;
      expect(call).toHaveAttribute("data-layout", "spotlight-expanded");
      expect(call).toHaveAttribute("data-members-hidden", "false");
    });
  });

  describe("audioOutputSwitcher", () => {
    it("is visible and can be clicked", async () => {
      const user = userEvent.setup();
      const switchFn = vi.fn();
      // Create mediaDevices with a speaker and an earpiece available,
      // with the speaker currently selected.
      // This is needed so that the audio switcher button is visible
      const available$ = new BehaviorSubject(
        new Map<string, { type: "speaker" } | { type: "earpiece" }>([
          ["speaker-id", { type: "speaker" }],
          ["earpiece-id", { type: "earpiece" }],
        ]),
      );
      const selected$ = new BehaviorSubject({
        id: "speaker-id",
        virtualEarpiece: false,
      });

      const mediaDevices = mockMediaDevices({
        audioOutput: {
          available$,
          selected$,
          select: switchFn,
        },
      });

      const { getByRole } = createInCallView({ mediaDevices });
      // The button should be visible. When current output is "speaker",
      const audioOutputBtn = getByRole("button", { name: "Loudspeaker" });
      expect(audioOutputBtn).toBeVisible();

      await user.click(audioOutputBtn);

      // Clicking the button should call select -> switchFn with the earpiece device id
      expect(switchFn).toHaveBeenCalledWith("earpiece-id");
    });
  });

  describe("touch interactions", () => {
    it("does not treat toolbar pointerup as a background tap", () => {
      const { vm, getByTestId } = createInCallView();
      const tapScreen = vi.spyOn(vm, "tapScreen");
      const toolbar = getByTestId("footer-container").firstElementChild;

      expect(toolbar).not.toBeNull();
      fireEvent(toolbar!, pointerEvent("pointerup", "touch"));

      expect(tapScreen).not.toHaveBeenCalled();
    });

    it("treats a touch on the call view background as a screen tap", () => {
      const { vm, container } = createInCallView();
      const tapScreen = vi.spyOn(vm, "tapScreen");
      const inRoom = container.firstElementChild;

      expect(inRoom).not.toBeNull();
      fireEvent(inRoom!, pointerEvent("pointerup", "touch"));

      expect(tapScreen).toHaveBeenCalledOnce();
    });

    it("does not unhover the screen for touch pointerleave", () => {
      const { vm, container } = createInCallView();
      const unhoverScreen = vi.spyOn(vm, "unhoverScreen");
      const inRoom = container.firstElementChild;

      expect(inRoom).not.toBeNull();
      fireEvent(
        inRoom!,
        pointerEvent("pointerout", "touch", document.createElement("div")),
      );

      expect(unhoverScreen).not.toHaveBeenCalled();
    });

    it("unhovers the screen for mouse pointerleave", () => {
      const { vm, container } = createInCallView();
      const unhoverScreen = vi.spyOn(vm, "unhoverScreen");
      const inRoom = container.firstElementChild;

      expect(inRoom).not.toBeNull();
      fireEvent(
        inRoom!,
        pointerEvent("pointerout", "mouse", document.createElement("div")),
      );

      expect(unhoverScreen).toHaveBeenCalledOnce();
    });
  });
});

// Media that opened nothing: the join captures as it always did
function fakeLocalMedia(): MatrixRTCSdk.LocalMedia {
  return {
    requests: [],
    tracks$: constant([]),
    capture: vi.fn(async () => Promise.resolve([])),
    release: vi.fn(),
    stop: vi.fn(),
    takeTracks: () => new Map(),
  };
}

function renderActiveCall(): RenderResult & { slot: RTCSlot } {
  const { client, matrixRoom } = getBasicRTCSession([local, alice]);
  const slot = mockSlot(matrixRoom.roomId);
  const result = render(
    <BrowserRouter>
      <MediaDevicesContext value={mockMediaDevices({})}>
        <BackgroundEffectsProvider
          effects={createAppBackgroundEffects(testScope())}
        >
          <TooltipProvider>
            <ActiveCall
              client={client}
              slot={slot}
              sentCallNotification$={NEVER}
              matrixRoom={matrixRoom}
              muteStates={mockMuteStates()}
              matrixInfo={matrixInfo}
              onShareClick={null}
              e2eeSystem={{ kind: E2eeType.NONE }}
              media={fakeLocalMedia()}
              stickyEventsSupported
              onLeft={(): void => {}}
            />
          </TooltipProvider>
        </BackgroundEffectsProvider>
      </MediaDevicesContext>
    </BrowserRouter>,
  );
  return { ...result, slot };
}

describe("rtcParticipationOptions", () => {
  const urlParams = getUrlParams("", "");
  afterEach(() => vi.restoreAllMocks());

  it("joins in Matrix 2.0 mode when the homeserver supports sticky events", () => {
    mockConfig({ matrix_rtc_mode: MatrixRTCMode.Matrix_2_0 });
    expect(rtcParticipationOptions(urlParams, true).matrixRTCMode).toBe(
      MatrixRTCMode.Matrix_2_0,
    );
  });

  it("falls back to compatibility mode when the homeserver lacks sticky events", () => {
    mockConfig({ matrix_rtc_mode: MatrixRTCMode.Matrix_2_0 });
    expect(rtcParticipationOptions(urlParams, false).matrixRTCMode).toBe(
      MatrixRTCMode.Compatibility,
    );
  });

  it("keeps compatibility mode when the homeserver lacks sticky events", () => {
    mockConfig({ matrix_rtc_mode: MatrixRTCMode.Compatibility });
    expect(rtcParticipationOptions(urlParams, false).matrixRTCMode).toBe(
      MatrixRTCMode.Compatibility,
    );
  });
});

describe("ActiveCall", () => {
  it("creates the view models and renders the end-call menu", async () => {
    const user = userEvent.setup();
    const { findByRole } = renderActiveCall();
    const endCallButton = await findByRole("button", { name: "End call" });
    expect(endCallButton).toBeVisible();
    await user.click(endCallButton);
    expect(
      await findByRole("menuitem", { name: "End for everyone" }),
    ).toBeVisible();
  });

  it("leaves the slot once gone, so that the next call can join it", async () => {
    const { findByTestId, unmount, slot } = renderActiveCall();
    await findByTestId("incall_end_call_menu");
    expect(slot.join).toHaveBeenCalled();
    const participation = slot.participation$.value!;
    expect(participation.leave).not.toHaveBeenCalled();

    unmount();
    expect(participation.leave).toHaveBeenCalled();
  });

  it("lays the call out for the size of its root element", async () => {
    // jsdom has no layout and no ResizeObserver: the root reports whatever
    // size we say, and the observer notifies whenever we tell it to
    let size = { width: 1000, height: 800 };
    const root = document.createElement("div");
    Object.defineProperty(root, "clientWidth", { get: () => size.width });
    Object.defineProperty(root, "clientHeight", { get: () => size.height });
    document.body.appendChild(root);

    const observers: (() => void)[] = [];
    const originalResizeObserver = window.ResizeObserver;
    window.ResizeObserver = class {
      public constructor(private readonly callback: ResizeObserverCallback) {}
      public observe(): void {
        observers.push(() => this.callback([], this as ResizeObserver));
      }
      public unobserve(): void {}
      public disconnect(): void {}
    } as unknown as typeof ResizeObserver;

    try {
      const mediaDevices = mockMediaDevices({});
      const { client, matrixRoom } = getBasicRTCSession([local, alice]);
      const { findByTestId, container } = render(
        <BrowserRouter>
          <RootElementProvider value={root}>
            <MediaDevicesContext value={mediaDevices}>
              <BackgroundEffectsProvider
                effects={createAppBackgroundEffects(testScope())}
              >
                <TooltipProvider>
                  <ActiveCall
                    client={client}
                    slot={mockSlot(matrixRoom.roomId)}
                    sentCallNotification$={NEVER}
                    matrixRoom={matrixRoom}
                    muteStates={mockMuteStates()}
                    matrixInfo={matrixInfo}
                    onShareClick={null}
                    e2eeSystem={{ kind: E2eeType.NONE }}
                    media={fakeLocalMedia()}
                    stickyEventsSupported
                    onLeft={(): void => {}}
                  />
                </TooltipProvider>
              </BackgroundEffectsProvider>
            </MediaDevicesContext>
          </RootElementProvider>
        </BrowserRouter>,
        { container: root },
      );
      await findByTestId("incall_end_call_menu");
      const call = container.querySelector("[data-layout]")!;
      expect(call.getAttribute("data-layout")).not.toBe("pip");

      // The host shrinks the container to a corner of its page. The window has
      // not changed at all — what matters is the element we were given.
      size = { width: 300, height: 300 };
      act(() => observers.forEach((notify) => notify()));
      expect(call.getAttribute("data-layout")).toBe("pip");

      size = { width: 1000, height: 800 };
      act(() => observers.forEach((notify) => notify()));
      expect(call.getAttribute("data-layout")).not.toBe("pip");
    } finally {
      window.ResizeObserver = originalResizeObserver;
      root.remove();
    }
  });
});
