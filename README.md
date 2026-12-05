# KHATEER AI

React Native and Expo application for KHATEER AI.

## Local development

1. Install Node.js 24 or newer and Android Studio/Android SDK.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and set `DEEPSEEK_API_KEY`.
4. Start the local ASR proxy with `npm run api`.
5. In another terminal, run `npm run android`.

The app records mono, 16 kHz WAV locally and sends a new audio segment to the local proxy every 15 seconds, then submits the final segment when recording stops. The proxy forwards each complete segment to DeepSeek Speech-to-Text, keeping the API key out of the mobile app. DeepSeek's ASR endpoint does not stream partial results, so the UI updates as each segment finishes. The emulator URL in `.env.example` is for local Android development only; production builds need an HTTPS backend URL. Android builds also use an Aliyun Google Maven mirror so required AndroidX packages can be fetched from networks where `dl.google.com` times out.

## Commands

- `npm run start` — start Expo Metro
- `npm run android` — build and run the Android app
- `npm run ios` — build and run the iOS app (requires macOS/Xcode)
- `npm run api` — run the local DeepSeek ASR proxy
- `npm run typecheck` — check TypeScript
