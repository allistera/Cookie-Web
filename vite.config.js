import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { bundleBudgetPlugin } from './scripts/bundleBudget.mjs'
import { localApiPlugin } from './scripts/localApi/plugin.js'
import { pruneVendorChunksPlugin } from './scripts/pruneVendorChunks.mjs'
import { sentryBuildConfig } from './scripts/sentryBuild.js'

// https://vite.dev/config/
export default defineConfig(({ mode, command }) => {
  // Expose .env values (DATABASE_URL) to the local API middleware.
  Object.assign(process.env, loadEnv(mode, process.cwd(), ''))
  const sentry = sentryBuildConfig(process.env, command, mode)

  return {
    define: command === 'build' ? sentry.define : undefined,
    build: {
      sourcemap: sentry.upload ? 'hidden' : false,
      // Native module preloads avoid shipping a legacy preload-only shim.
      // Browsers without preload support still load native ES modules.
      modulePreload: { polyfill: false },
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'browser-core',
                test: /node_modules[\\/](@vue|vue|vue-router|pinia|dompurify)[\\/]/u,
                tags: ['$initial'],
                priority: 20,
              },
              {
                // Editor.js and its tools load together on the first document
                // opened (src/features/documents/editorJs.js): one request, one chunk in the
                // service worker's runtime cache.
                name: 'editorjs',
                test: /node_modules[\\/](@editorjs[\\/]|editorjs-drag-drop[\\/])/u,
                priority: 10,
              },
              {
                // Consolidate existing startup dependencies so per-chunk
                // Sentry debug IDs fit within the unchanged bundle budgets.
                name: 'app-shared',
                test: fileURLToPath(new URL('./src/', import.meta.url)),
                tags: ['$initial'],
                minShareCount: 2,
                includeDependenciesRecursively: false,
              },
            ],
          },
        },
      },
    },
    plugins: [
      // All components use <script setup>. Omit the Options API runtime
      // from the entry bundle in both the app and its browser tests.
      vue({ features: { optionsAPI: false } }),
      vueDevTools(),
      localApiPlugin(),
      pruneVendorChunksPlugin(),
      bundleBudgetPlugin(),
      sentry.upload && sentryVitePlugin(sentry.pluginOptions),
    ],
    server: {
      port: 5180,
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    test: {
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{js,vue}', 'api/**/*.js', 'worker/**/*.js'],
        exclude: ['**/__tests__/**', '**/*.{test,spec}.js'],
        reporter: ['text', 'json', 'json-summary', 'lcov'],
      },
    },
  }
})
