/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type Meta, type StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { animated } from "@react-spring/web";
import { Button } from "@vector-im/compound-web";

import styles from "./InCallView.module.css";
import footerStyles from "../components/CallFooter.module.css";
import { type MediaMenuSnapshot } from "../components/MediaMenuViewModel";
import { CallFooter, type FooterSnapshot } from "../components/CallFooter";
import { Grid, type TileProps } from "../grid/Grid";
import { makeSpotlightExpandedLayout } from "../grid/SpotlightExpandedLayout";
import { RootElementProvider } from "../RootElementContext";
import { constant } from "../state/Behavior";
import { ObservableScope } from "../state/ObservableScope";
import {
  GridTileViewModel,
  SpotlightTileViewModel,
  type TileViewModel,
} from "../state/TileViewModel";
import { type SpotlightExpandedLayout } from "../state/layout-types";
import { createFloatingTile } from "../state/FloatingTile";
import { createRingingMedia } from "../state/media/RingingMediaViewModel";
import { createStaticViewModel, useStaticViewModel } from "../state/ViewModel";
import { useBehavior } from "../useBehavior";

const layers = makeSpotlightExpandedLayout({
  minBounds$: constant({ width: 800, height: 500 }),
});

const inactiveMenu = createStaticViewModel<MediaMenuSnapshot>({
  enabled: false,
  busy: false,
  toggle: undefined,
  options: [],
  selected: undefined,
  select: undefined,
  outputOptions: [],
  selectedOutput: undefined,
  selectOutput: undefined,
  cameraTrack: null,
  backgroundEffect: undefined,
  backgroundEffects: [],
  backgroundEffectNotice: undefined,
  backgroundEffectSettling: false,
  backgroundImageRefusal: undefined,
  selectBackgroundEffect: undefined,
  addBackgroundImage: undefined,
  removeBackgroundEffect: undefined,
});

function MemberVisibilityStory({
  initiallyHidden,
  toolbarVisible = true,
  overflowing = false,
}: {
  initiallyHidden: boolean;
  toolbarVisible?: boolean;
  overflowing?: boolean;
}): ReactNode {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [model, setModel] = useState<SpotlightExpandedLayout | null>(null);
  const [hidden, setHidden] = useState(initiallyHidden);
  const vm = useStaticViewModel({ membersHidden: hidden });
  const membersHidden = useBehavior(vm.membersHidden$);
  const footerVm = useStaticViewModel<FooterSnapshot>({
    audioMenuVm: inactiveMenu,
    cameraMenuVm: inactiveMenu,
    asOverlay: true,
    showFooter: toolbarVisible,
    hideControls: false,
    showModals: true,
    buttonSize: "lg",
    showLogo: false,
    toggleScreenSharing: undefined,
    openSettings: undefined,
    hangup: undefined,
    terminateCall: undefined,
    terminationState: "idle",
    notifyControlInteraction: undefined,
    layoutSwitchVm: null,
    sharingScreen: false,
    audioOutputSwitcher: undefined,
    reactionIdentifier: undefined,
    reactionData: undefined,
    participantCount: 2,
    debugTileLayout: false,
    tileStoreGeneration: undefined,
  });

  useEffect(() => {
    const scope = new ObservableScope();
    setModel({
      type: "spotlight-expanded",
      spotlight: new SpotlightTileViewModel(
        scope,
        constant([]),
        constant(true),
        constant("transparent"),
      ),
      pip: {
        ...createFloatingTile(scope, { block: "start", inline: "end" }),
        vm: new GridTileViewModel(
          constant(
            createRingingMedia({
              id: "preview",
              userId: "@presenter:example.org",
              displayName$: constant("Presenter"),
              mxcAvatarUrl$: constant(undefined),
              pickupState$: constant("ringing"),
              intent: "video",
            }),
          ),
        ),
      },
    });
    return (): void => scope.end();
  }, []);

  return (
    <>
      <Button kind="secondary" onClick={() => setHidden(!hidden)}>
        {membersHidden ? "Show members" : "Hide members"}
      </Button>
      <div
        ref={setRoot}
        data-element-call-root
        data-layout="spotlight-expanded"
        data-members-hidden={membersHidden}
        className={`${styles.inRoom} ${overflowing ? styles.overflowing : ""} cpd-theme-dark`}
        style={{ height: 500, container: "element-call / size" }}
      >
        <RootElementProvider value={root}>
          <div className={styles.media}>
            {model && (
              <>
                <Grid
                  className={styles.fixedGrid}
                  model={model}
                  Layout={layers.fixed}
                  Tile={PreviewTile}
                />
                <Grid
                  className={styles.scrollingGrid}
                  model={model}
                  Layout={layers.scrolling}
                  Tile={PreviewTile}
                />
              </>
            )}
          </div>
          <CallFooter className={styles.footer} vm={footerVm} />
        </RootElementProvider>
      </div>
    </>
  );
}

// Synthetic streams exercise video-element lifetime without a Matrix backend.
function PreviewTile({
  ref,
  model,
  style,
  className,
}: TileProps<TileViewModel, HTMLDivElement>): ReactNode {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const camera = model instanceof GridTileViewModel;
  useEffect(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const context = canvas.getContext("2d")!;
    context.fillStyle = camera ? "#314c78" : "#176a5a";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const stream = canvas.captureStream();
    videoRef.current!.srcObject = stream;
    return (): void => stream.getTracks().forEach((track) => track.stop());
  }, [camera]);
  return (
    <animated.div
      ref={ref}
      className={`${className} ${styles.tile}`}
      style={style}
      data-maximised={!camera}
    >
      <video
        ref={videoRef}
        className={camera ? undefined : styles.spotlightItem}
        data-background="transparent"
        data-video-enabled="true"
        aria-hidden="false"
        data-testid={camera ? "camera-preview" : "shared-screen"}
        autoPlay
        muted
        playsInline
        style={{ width: "100%", height: "100%" }}
      />
      {camera && (
        <Button
          kind="secondary"
          style={{ position: "absolute", bottom: 0 }}
          aria-label="Camera options"
        >
          Options
        </Button>
      )}
    </animated.div>
  );
}

const meta = {
  title: "Call/Member visibility",
  component: MemberVisibilityStory,
  args: { initiallyHidden: false },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof MemberVisibilityStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MembersVisible: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const main = await canvas.findByTestId("shared-screen");
    const camera = await canvas.findByTestId("camera-preview");
    await waitFor(async () => {
      await expect(
        (main as HTMLVideoElement).readyState,
      ).toBeGreaterThanOrEqual(2);
      await expect(
        (camera as HTMLVideoElement).readyState,
      ).toBeGreaterThanOrEqual(2);
      await expect(camera.getBoundingClientRect().width).toBeGreaterThan(0);
      await expect(getComputedStyle(camera.parentElement!).opacity).toBe("1");
    });
    const footer = canvas.getByTestId("footer-container");
    const toolbar = footer.querySelector<HTMLElement>(
      `.${footerStyles.toolbar}`,
    )!;
    await expect(getComputedStyle(footer).backgroundImage).toBe("none");
    await expect(getComputedStyle(toolbar).backgroundImage).toContain(
      "linear-gradient",
    );
    const stream = (main as HTMLVideoElement).srcObject;
    const cameraStream = (camera as HTMLVideoElement).srcObject;
    for (let cycle = 0; cycle < 2; cycle++) {
      await userEvent.click(
        canvas.getByRole("button", { name: "Hide members" }),
      );
      await expect(camera).not.toBeVisible();
      await expect(main).toBeVisible();
      await expect(getComputedStyle(footer).backgroundImage).toBe("none");
      await expect(
        canvas.queryByRole("button", { name: "Camera options" }),
      ).not.toBeInTheDocument();
      await expect(canvas.getByTestId("camera-preview")).toBe(camera);
      await expect((main as HTMLVideoElement).srcObject).toBe(stream);
      await expect((camera as HTMLVideoElement).srcObject).toBe(cameraStream);
      await userEvent.click(
        canvas.getByRole("button", { name: "Show members" }),
      );
      await expect(camera).toBeVisible();
      await expect(getComputedStyle(footer).backgroundImage).toBe("none");
      await expect(getComputedStyle(toolbar).backgroundImage).toContain(
        "linear-gradient",
      );
    }
  },
};

export const MembersHidden: Story = {
  args: { initiallyHidden: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const camera = await canvas.findByTestId("camera-preview");
    const main = await canvas.findByTestId("shared-screen");
    await waitFor(async () => {
      await expect(main).toBeVisible();
    });
    await expect(camera).not.toBeVisible();
    const footer = canvas.getByTestId("footer-container");
    await expect(getComputedStyle(footer).backgroundImage).toBe("none");
    await userEvent.click(canvas.getByRole("button", { name: "Show members" }));
    await expect(camera).toBeVisible();
  },
};

export const PortraitMembersHidden: Story = {
  ...MembersHidden,
  globals: { viewport: { value: "mobile2", isRotated: false } },
};

export const MembersAndToolbarHidden: Story = {
  ...MembersHidden,
  args: { initiallyHidden: true, toolbarVisible: false },
};

export const OverflowingMembersHidden: Story = {
  ...MembersHidden,
  args: { initiallyHidden: true, overflowing: true },
};
