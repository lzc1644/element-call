/*
Copyright 2025 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { defineConfig } from "vite";

import { vitePluginsConfig, withoutMatrixCrypto } from "./vite.config.ts";

// Config for the widget RTC SDK: a single bundle that wraps the sdk/ package for
// a widget page. CI deploys it as the `pr<N>-widget-rtc-sdk` Netlify preview.
export default defineConfig(({ mode }) => {
  const config = vitePluginsConfig({ mode, html: false });
  return {
    ...config,
    worker: { format: "es" as const },
    // Relative URLs, so the bundle can be hosted under any path
    base: "./",
    // Otherwise the developer's own config.json in `public` is copied into the output
    publicDir: false,
    build: {
      // Optimised for production (`build:widget-rtc-sdk:production`): minified and
      // without source maps, which nothing uploads for this bundle. Readable in
      // development.
      minify: mode === "production",
      sourcemap: mode !== "production",
      manifest: true,
      lib: {
        formats: ["es" as const],
        entry: "./widget-rtc-sdk/main.ts",
        name: "WidgetRtcSdk",
        fileName: "widget-rtc-sdk",
      },
    },
    plugins: [config.plugins, withoutMatrixCrypto()],
  };
});
