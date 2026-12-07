import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import solid from 'vite-plugin-solid'

const backend = process.env.MIDIFY_API ?? 'http://127.0.0.1:3000'

export default defineConfig({
  plugins: [
    solid(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'midify',
        short_name: 'midify',
        description: '친구들끼리 쓰는 음악 스트리밍',
        lang: 'ko',
        display: 'standalone',
        start_url: '/',
        background_color: '#0b0b0f',
        theme_color: '#0b0b0f',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // 앱 셸만 캐시 (오프라인으로 켜도 앱이 뜬다). API·HLS는 절대 서비스 워커가 건드리지 않게 한다.
        // 오프라인 저장한 음원은 앱이 Cache Storage에 직접 넣고 꺼낸다 (src/lib/offline/store.ts)
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        // hls.js(≈580KB)는 iOS/Safari엔 필요 없어서 프리캐시에서 빼고, 쓰는 브라우저에서만 런타임 캐시
        globIgnores: ['**/hls-*.js'],
        runtimeCaching: [
          { urlPattern: /\/assets\/hls-.*\.js$/, handler: 'CacheFirst' },
          // 한글 폰트는 쓰는 글자 묶음만 그때그때 받는다 (해시 파일명이라 영구 캐시)
          { urlPattern: /\/assets\/.*\.woff2$/, handler: 'CacheFirst', options: { cacheName: 'fonts', expiration: { maxEntries: 120 } } },
          // 오프라인 저장한 곡의 아트: 앱이 CORS로 받아 'midify-art'에 넣어 둔다 (src/lib/offline/sync.ts) → <img>는 여기서 먼저.
          // 평소 <img>가 받는 그림은 불투명 응답(상태 0)이라 캐시하지 않는다 (용량을 크게 잡아먹는다)
          {
            urlPattern: /^https:\/\/(is\d+-ssl\.mzstatic\.com|i\.ytimg\.com)\//,
            handler: 'CacheFirst',
            options: { cacheName: 'midify-art', cacheableResponse: { statuses: [200] }, matchOptions: { ignoreVary: true } },
          },
        ],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/hls\//],
      },
    }),
  ],
  server: {
    port: 5173,
    proxy: { '/api': backend, '/hls': backend },
  },
})
