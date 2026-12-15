/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { animated } from "@react-spring/web";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link } from "@vector-im/compound-web";
import { type JSX, type ReactNode, useMemo, useState } from "react";
import useMeasure from "react-use-measure";
import { BehaviorSubject, NEVER } from "rxjs";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { E2eeType } from "../e2ee/e2eeType";
import { Grid, type TileProps } from "../grid/Grid";
import { makeGridLayout } from "../grid/GridLayout";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { ReactionsSenderContext } from "../reactions/useReactionsSender";
import inCallViewStyles from "../room/InCallView.module.css";
import { RootElementProvider } from "../RootElementContext";
import { constant } from "../state/Behavior";
import { type GridLayout } from "../state/layout-types";
import { type LayoutMode } from "../state/LayoutSwitchViewModel";
import { createBaseUserMedia } from "../state/media/UserMediaViewModel";
import { MediaDevices } from "../state/MediaDevices";
import { globalScope } from "../state/ObservableScope";
import { GridTileViewModel, type TileViewModel } from "../state/TileViewModel";
import { useStaticViewModel } from "../state/ViewModel";
import { CallFooter, type FooterSnapshot } from "./CallFooter";
import styles from "./CallFooter.module.css";
import { type MediaMenuSnapshot } from "./MediaMenuViewModel";

// consts for tests
const reactionIdentifier = "@user:example.com:DEVICE";
const reactionData = {
  handsRaised$: new BehaviorSubject({}),
  reactions$: new BehaviorSubject({}),
};

const mediaDevices = new MediaDevices(globalScope, {
  controlledAudioDevices: false,
});

function menu(
  kind: "audio" | "video",
  withDevices: boolean,
): MediaMenuSnapshot {
  const device = kind === "audio" ? "Microphone" : "Camera";
  return {
    enabled: true,
    busy: false,
    toggle: fn(),
    options: withDevices
      ? [
          { id: "1", label: { type: "name", name: `${device} 1` } },
          { id: "2", label: { type: "name", name: `${device} 2` } },
        ]
      : [],
    selected: "1",
    select: fn(),
    outputOptions:
      withDevices && kind === "audio"
        ? [
            {
              id: "default",
              label: { type: "default", name: "Built-in Output" },
            },
          ]
        : [],
    selectedOutput: "default",
    selectOutput: fn(),
    backgroundEffect: "none",
    backgroundEffects:
      kind === "video"
        ? [
            { id: "none", kind: "none" },
            { id: "blur", kind: "blur" },
          ]
        : [],
    backgroundEffectNotice: undefined,
    backgroundEffectSettling: false,
    backgroundImageRefusal: undefined,
    selectBackgroundEffect: fn(),
    addBackgroundImage: undefined,
    removeBackgroundEffect: undefined,
    cameraTrack: null,
  };
}

/**
 * A wrapper component that is used for:
 *  - exposing the snapshot via props so the storybook documents the snapshot properties (basically unpack them form the vm)
 *  - constructing the layout switch and the menus' view models; the menus'
 *    own states are in the MediaMenuButton stories
 *  - Add additional react context
 * The paraeters are all params from the FooterSnapshot,
 * the Snapshot of the vm, the wrapper will create a mocked vm from it and pass it to the CallFooter.
 * `children` is used for the "Back to Recents" button in the lobby stories, but can be used for anything really.
 * @returns A component that renders the CallFooter based on primitive snapshot params (not a view model). Which is what we want for storybook.
 */
function CallFooterStoryWrapper({
  children,
  layout,
  setLayout,
  theme,
  height = 600,
  width,
  platform = "desktop",
  participantGrid = false,
  withDevices,
  audioMenu,
  cameraMenu,
  ...vmSnapshot
}: Omit<FooterSnapshot, "layoutSwitchVm" | "audioMenuVm" | "cameraMenuVm"> & {
  children?: false | JSX.Element | JSX.Element[] | undefined;
  layout: LayoutMode | null;
  setLayout: (value: LayoutMode) => void;
  theme: "light" | "dark";
  height?: number;
  width?: number;
  platform?: "desktop" | "android" | "ios";
  participantGrid?: boolean;
  withDevices: boolean;
  audioMenu?: Partial<MediaMenuSnapshot>;
  cameraMenu?: Partial<MediaMenuSnapshot>;
}): ReactNode {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [controlsHidden, setControlsHidden] = useState(false);
  const [footerRef, footerBounds] = useMeasure();
  const audioMenuVm = useStaticViewModel({
    ...menu("audio", withDevices),
    ...audioMenu,
  });
  const cameraMenuVm = useStaticViewModel({
    ...menu("video", withDevices),
    ...cameraMenu,
  });
  const vm = useStaticViewModel({
    ...vmSnapshot,
    showFooter: vmSnapshot.showFooter && !controlsHidden,
    layoutSwitchVm: layout && { layout$: constant(layout), setLayout },
    audioMenuVm,
    cameraMenuVm,
  });
  return (
    <MediaDevicesContext value={mediaDevices}>
      {participantGrid && (
        <button onClick={() => setControlsHidden(!controlsHidden)}>
          Toggle controls
        </button>
      )}
      <div
        ref={setRoot}
        data-element-call-root
        data-platform={platform}
        style={{ height, width, container: "element-call / size" }}
        className={`${inCallViewStyles.inRoom} cpd-theme-${theme}`}
      >
        <RootElementProvider value={root}>
          <ReactionsSenderContext
            value={{
              supportsReactions: false,
              toggleRaisedHand: async () => Promise.resolve(),
              sendReaction: async () => Promise.resolve(),
            }}
          >
            {participantGrid ? (
              <div
                className={`${inCallViewStyles.inRoom} ${inCallViewStyles.overflowing}`}
                data-testid="grid-call"
              >
                <div
                  className={inCallViewStyles.media}
                  style={{
                    "--call-footer-height": `${footerBounds.height}px`,
                  }}
                >
                  <ParticipantGrid width={width ?? 390} height={height} />
                </div>
                <CallFooter
                  vm={vm}
                  ref={footerRef}
                  className={inCallViewStyles.footer}
                />
              </div>
            ) : (
              <CallFooter vm={vm}>{children}</CallFooter>
            )}
          </ReactionsSenderContext>
        </RootElementProvider>
      </div>
    </MediaDevicesContext>
  );
}

const fnArgType = {
  control: { type: "select" as const },
  options: ["MockedCallback", "undefined"],
  mapping: { MockedCallback: fn(), undefined: undefined },
};

const meta = {
  component: CallFooterStoryWrapper,
  argTypes: {
    layout: {
      control: "radio",
      options: ["grid", "spotlight"] satisfies LayoutMode[],
    },
    audioOutputSwitcher: {
      control: "select",
      options: ["NoOutputCallback", "speaker", "earpiece"],
      table: { defaultValue: { summary: "NoOutputCallback" } },
      mapping: {
        NoOutputCallback: undefined,
        // This is inverersed (speaker<->earpice) because the switcher object stores the target output, not the current one.
        speaker: { targetOutput: "earpiece", switch: fn() },
        earpiece: { targetOutput: "speaker", switch: fn() },
      },
    },
    toggleScreenSharing: fnArgType,
    openSettings: fnArgType,
    hangup: fnArgType,
    terminateCall: fnArgType,
    theme: {
      control: "radio",
      options: ["light", "dark"],
    },
  },
} satisfies Meta<typeof CallFooterStoryWrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    layout: "grid",
    setLayout: fn(),
    withDevices: false,
    openSettings: fn(),
    toggleScreenSharing: fn(),
    hangup: fn(),
    terminateCall: fn(),
    terminationState: "idle",
    notifyControlInteraction: undefined,
    participantCount: 3,
    theme: "dark",
    buttonSize: "lg",
    showLogo: false,
    showFooter: true,
    hideControls: false,
    asOverlay: false,
    showModals: true,
    sharingScreen: false,
    audioOutputSwitcher: undefined,
    reactionIdentifier: undefined,
    reactionData: undefined,
    debugTileLayout: false,
    tileStoreGeneration: undefined,
  },
  parameters: {
    layout: "fullscreen",
  },
};

export const StaysWhileAMenuIsOpen: Story = {
  ...Default,
  args: {
    ...Default.args,
    withDevices: true,
    // In a short window the footer overlays the call and hides itself.
    asOverlay: true,
    showFooter: true,
  },
  play: async ({ canvasElement }): Promise<void> => {
    const footer = canvasElement.querySelector<HTMLElement>(
      '[data-testid="footer-container"]',
    )!;
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "Microphone" }),
    );
    await expect(document.body.querySelector('[role="menu"]')).not.toBeNull();

    // The call hides the toolbar while its menu still owns focus.
    footer.classList.add(styles.hidden);
    footer.dataset.controlsVisible = "false";
    const toolbar = footer.querySelector<HTMLElement>(`.${styles.toolbar}`)!;
    await waitFor(async () => {
      await expect(getComputedStyle(toolbar).opacity).toBe("1");
      await expect(getComputedStyle(toolbar).pointerEvents).toBe("auto");
      await expect(getComputedStyle(toolbar).transform).toBe(
        "matrix(1, 0, 0, 1, 0, 0)",
      );
    });
  },
};

export const AndroidMenuKeepsScrollClearance: Story = {
  ...StaysWhileAMenuIsOpen,
  args: {
    ...StaysWhileAMenuIsOpen.args,
    participantGrid: true,
    platform: "android",
    width: 390,
    height: 750,
  },
  play: async (context): Promise<void> => {
    await StaysWhileAMenuIsOpen.play?.(context);
    const media = context.canvasElement.querySelector<HTMLElement>(
      `.${inCallViewStyles.media}`,
    )!;
    await expect(
      Number.parseFloat(
        getComputedStyle(media).getPropertyValue("--call-footer-clearance"),
      ),
    ).toBeGreaterThan(0);
  },
};

export const AudioBusy: Story = {
  ...Default,
  args: {
    ...Default.args,
    audioMenu: { busy: true },
  },
};

export const VideoBusy: Story = {
  ...Default,
  args: {
    ...Default.args,
    cameraMenu: { busy: true },
  },
};
export const AudioVideoEnabled: Story = {
  ...Default,
  args: {
    ...Default.args,
    audioMenu: { toggle: fn() },
    cameraMenu: { toggle: fn() },
    terminateCall: undefined,
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);

    await userEvent.click(canvas.getByRole("button", { name: "Adjust view" }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole(
        "menuitemradio",
        { name: "Spotlight" },
      ),
    );
    await expect(args.setLayout).toHaveBeenCalledWith("spotlight");

    const micButtonMute = canvas.getByRole("switch", {
      name: "Mute microphone",
    });
    await userEvent.click(micButtonMute);
    await expect(args.audioMenu?.toggle).toHaveBeenCalled();

    const videoMuteButton = canvas.getByRole("switch", {
      name: "Stop video",
    });
    await userEvent.click(videoMuteButton);
    await expect(args.cameraMenu?.toggle).toHaveBeenCalled();
    const screenShare = canvas.getByRole("switch", {
      name: "Share screen",
    });
    await userEvent.click(screenShare);
    await expect(args.toggleScreenSharing).toHaveBeenCalled();
    const endCall = canvas.getByRole("button", {
      name: "End call",
    });
    await userEvent.click(endCall);
    await expect(args.hangup).toHaveBeenCalled();
  },
};

export const WithLogo: Story = {
  ...Default,
  args: {
    ...Default.args,
    showLogo: true,
  },
};

/** Switching to grid, and the footer's own buttons, act. */
export const SpotlightMode: Story = {
  ...Default,
  args: {
    ...Default.args,
    layout: "spotlight",
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Adjust view" }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole(
        "menuitemradio",
        { name: "Grid" },
      ),
    );
    await expect(args.setLayout).toHaveBeenCalledWith("grid");
    await userEvent.click(canvas.getByRole("switch", { name: "Share screen" }));
    await expect(args.toggleScreenSharing).toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "End call" }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole("menuitem", {
        name: "Leave call",
      }),
    );
    await expect(args.hangup).toHaveBeenCalled();
  },
};

export const WithAudioOutputSpeaker: Story = {
  ...Default,
  args: {
    ...Default.args,
    audioOutputSwitcher: { targetOutput: "earpiece", switch: fn() },
  },
};

export const WithAudioOutputEarpiece: Story = {
  ...Default,
  args: {
    ...Default.args,
    audioOutputSwitcher: { targetOutput: "speaker", switch: fn() },
  },
};
export const WithReactions: Story = {
  ...Default,
  args: {
    ...Default.args,
    reactionIdentifier,
    reactionData,
  },
};
export const Pip: Story = {
  ...Default,
  args: {
    ...Default.args,
    buttonSize: "md",
    layout: null,
    terminateCall: undefined,
  },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).queryByRole("button", { name: "Adjust view" }),
    ).not.toBeInTheDocument();
  },
};
export const NoControls: Story = {
  ...Default,
  args: {
    ...Default.args,
    hideControls: true,
  },
};

export const DebugData: Story = {
  ...Default,
  args: {
    ...Default.args,
    debugTileLayout: true,
    tileStoreGeneration: 74,
  },
};

export const MobileLayout: Story = {
  ...Default,
  args: {
    ...Default.args,
    audioOutputSwitcher: { targetOutput: "speaker", switch: fn() },
  },
  globals: {
    viewport: { value: "mobile2", isRotated: false },
  },
  parameters: {
    ...Default.parameters,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const footer = canvas.getByTestId("footer-container");
    const toolbar = footer.firstElementChild;

    await expect(toolbar).not.toBeNull();
    await expect(toolbar!.getBoundingClientRect().width).toBeLessThanOrEqual(
      footer.getBoundingClientRect().width,
    );
    for (const button of within(toolbar as HTMLElement).getAllByRole(
      "button",
    )) {
      if (button.hasAttribute("data-size"))
        await expect(button).toHaveAttribute("data-size", "lg");
    }
  },
};

export const LightThemeOverlay: Story = {
  ...Default,
  args: {
    ...Default.args,
    asOverlay: true,
    theme: "light",
  },
  play: async ({ canvasElement }) => {
    const toolbar = within(canvasElement).getByTestId("footer-container")
      .firstElementChild as HTMLElement;
    const toolbarBackground = getComputedStyle(toolbar).getPropertyValue(
      "--call-footer-toolbar-background",
    );
    const canvasBackground = getComputedStyle(toolbar)
      .getPropertyValue("--cpd-color-bg-canvas-default")
      .trim();

    await expect(toolbarBackground).toContain(canvasBackground);
  },
};

export const Lobby: Story = {
  ...Default,
  args: {
    ...Default.args,
    openSettings: undefined,
    layout: null,
    toggleScreenSharing: undefined,
  },
  parameters: {
    ...Default.parameters,
  },
};

export const LobbyMobile: Story = {
  ...Default,
  args: {
    ...Default.args,
    layout: null,
    toggleScreenSharing: undefined,
  },
  globals: {
    viewport: { value: "mobile2", isRotated: false },
  },
  parameters: {
    ...Default.parameters,
  },
};

export const LobbyRecentButton: Story = {
  ...Default,
  args: {
    ...Default.args,
    children: <Link>Back To Recents</Link>,
    layout: null,
    toggleScreenSharing: undefined,
  },
  parameters: {
    ...Default.parameters,
  },
};

export const LobbyRecentButtonMobile: Story = {
  ...Default,
  args: {
    ...Default.args,
    children: <Link>Back To Recents</Link>,
    layout: null,
    toggleScreenSharing: undefined,
  },
  globals: {
    viewport: { value: "mobile2", isRotated: false },
  },
  parameters: {
    ...Default.parameters,
  },
};

export const DesktopOverlay: Story = {
  ...Default,
  args: { ...Default.args, asOverlay: true },
  play: async ({ canvasElement }) => {
    const footer = within(canvasElement).getByTestId("footer-container");
    const toolbar = footer.firstElementChild as HTMLElement;
    await expect(getComputedStyle(footer).position).toBe("absolute");
    await expect(getComputedStyle(toolbar).backgroundImage).toContain(
      "linear-gradient",
    );
    await expect(getComputedStyle(toolbar).boxShadow).not.toBe("none");
  },
};

export const AndroidFloatingGrid: Story = {
  ...Default,
  args: {
    ...Default.args,
    asOverlay: true,
    platform: "android",
    participantGrid: true,
    width: 390,
    height: 700,
    toggleScreenSharing: undefined,
    audioOutputSwitcher: { targetOutput: "speaker", switch: fn() },
  },
  play: assertFloatingGrid,
};

export const IOSFloatingGrid: Story = {
  ...AndroidFloatingGrid,
  args: { ...AndroidFloatingGrid.args, platform: "ios" },
};

export const ShortNarrowFloatingGrid: Story = {
  ...AndroidFloatingGrid,
  args: { ...AndroidFloatingGrid.args, width: 320, height: 380 },
};

async function assertFloatingGrid({
  canvasElement,
}: {
  canvasElement: HTMLElement;
}): Promise<void> {
  const canvas = within(canvasElement);
  const call = canvas.getByTestId("grid-call");
  const footer = canvas.getByTestId("footer-container");
  const toolbar = footer.firstElementChild as HTMLElement;
  const grid = call.querySelector('[data-scrollable="true"]') as HTMLElement;
  const bottom = call.getBoundingClientRect().bottom;
  await waitFor(async () => {
    await expect(grid.getBoundingClientRect().bottom).toBe(bottom);
    await expect(grid.scrollHeight).toBeGreaterThan(grid.clientHeight);
  });
  await expect(getComputedStyle(footer).position).toBe("absolute");
  await expect(getComputedStyle(footer).backgroundImage).toBe("none");
  await expect(getComputedStyle(footer).backgroundColor).toBe(
    "rgba(0, 0, 0, 0)",
  );
  const toolbarStyle = getComputedStyle(toolbar);
  await expect(toolbarStyle.backgroundImage).toContain("linear-gradient");
  await expect(toolbarStyle.borderTopStyle).toBe("solid");
  await expect(Number.parseFloat(toolbarStyle.borderTopWidth)).toBeGreaterThan(
    0,
  );
  await expect(toolbarStyle.boxShadow).not.toBe("none");
  await expect(toolbarStyle.backdropFilter).toContain("blur(");
  await expect(Number.parseFloat(toolbarStyle.paddingTop)).toBeGreaterThan(0);
  await expect(Number.parseFloat(toolbarStyle.paddingLeft)).toBeGreaterThan(0);
  const mic = canvas.getByRole("switch", { name: "Mute microphone" });
  await expect(getComputedStyle(mic).backgroundColor).not.toBe(
    "rgba(0, 0, 0, 0)",
  );
  await expect(toolbar.getBoundingClientRect().right).toBeLessThanOrEqual(
    call.getBoundingClientRect().right,
  );
  const visibleHeight = grid.clientHeight;
  const visibleScrollHeight = grid.scrollHeight;
  grid.scrollTop = grid.scrollHeight;
  await waitFor(async () => {
    const last = canvas.getAllByTestId("participant").at(-1)!;
    await expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toolbar.getBoundingClientRect().top,
    );
  });
  await userEvent.click(
    canvas.getByRole("button", { name: "Toggle controls" }),
  );
  await waitFor(async () => {
    await expect(footer).toHaveAttribute("data-controls-visible", "false");
    await expect(
      getComputedStyle(grid).getPropertyValue("--call-footer-clearance").trim(),
    ).toBe("0px");
    await expect(grid.clientHeight).toBe(visibleHeight);
    await expect(grid.scrollHeight).toBeLessThan(visibleScrollHeight);
  });
  // Keyboard-revealed controls need the same final-row clearance as visible ones.
  mic.focus();
  await waitFor(async () => {
    await expect(getComputedStyle(toolbar).opacity).toBe("1");
    await expect(grid.scrollHeight).toBe(visibleScrollHeight);
  });
  grid.scrollTop = grid.scrollHeight;
  await waitFor(async () => {
    const last = canvas.getAllByTestId("participant").at(-1)!;
    await expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toolbar.getBoundingClientRect().top,
    );
  });
  mic.blur();
  await userEvent.click(
    canvas.getByRole("button", { name: "Toggle controls" }),
  );
  await waitFor(async () => {
    await expect(grid.scrollHeight).toBe(visibleScrollHeight);
    await expect(grid.getBoundingClientRect().bottom).toBe(bottom);
  });
}

function ParticipantGrid({
  width,
  height,
}: {
  width: number;
  height: number;
}): ReactNode {
  const model = useMemo<GridLayout>(
    () => ({
      type: "grid",
      grid: Array.from(
        { length: 20 },
        (_, i) =>
          new GridTileViewModel(
            constant({
              ...createBaseUserMedia(globalScope, {
                id: String(i),
                userId: `@participant${i}:example.org`,
                displayName$: constant(`Participant ${i + 1}`),
                mxcAvatarUrl$: constant(undefined),
                member: {
                  local: true,
                  tracks$: constant(null),
                  encryptionError$: NEVER,
                },
                transport$: constant(undefined),
                encryptionSystem: { kind: E2eeType.NONE },
                rtcBackendIdentity: String(i),
                handRaised$: constant(null),
                reaction$: constant(null),
              }),
              local: true as const,
              mirror$: constant(false),
              alwaysShow$: constant(false),
              setAlwaysShow: fn(),
              switchCamera$: constant(null),
            }),
          ),
      ),
      setVisibleTiles: fn(),
    }),
    [],
  );
  const layout = useMemo(
    () => makeGridLayout({ minBounds$: constant({ width, height }) }),
    [width, height],
  );
  return (
    <Grid
      model={model}
      Layout={layout.scrolling}
      Tile={ParticipantTile}
      scrolling
      className={inCallViewStyles.scrollingGrid}
    />
  );
}

function ParticipantTile({
  ref,
  style,
  model,
  className,
}: TileProps<TileViewModel, HTMLDivElement>): ReactNode {
  return (
    <animated.div
      ref={ref}
      style={{ ...style, background: "var(--cpd-color-bg-subtle-secondary)" }}
      data-testid="participant"
      className={`${className ?? ""} ${inCallViewStyles.tile}`}
    >
      {model instanceof GridTileViewModel
        ? model.media$.value.displayName$.value
        : null}
    </animated.div>
  );
}
