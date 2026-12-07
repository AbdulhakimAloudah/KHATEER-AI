# KHATEER AI

React Native and Expo application for KHATEER AI.

## Local development

1. Install Node.js 24 or newer and Android Studio/Android SDK.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and set `DEEPSEEK_API_KEY`.
4. Set `EXPO_PUBLIC_ASR_URL` to a host address reachable by the phone, for example `http://192.168.1.10:3000/asr` when the PC address is `192.168.1.10`.
5. Start the local ASR proxy with `npm run api`.
6. In another terminal, run `npm run android`.

## Install on a physical Android phone

The Android APK talks to the ASR proxy running on this PC. Keep the phone and PC on the same Wi-Fi network, set `EXPO_PUBLIC_ASR_URL` to the PC's current local IPv4 address, run `npm run api`, and install `dist/KHATEER-AI-HONOR.apk`. If Windows Firewall prompts when starting the proxy, allow private-network access. Rebuild the APK after changing the PC address.

## Native speech-recognition test

The standalone `SpeechRecognitionTestScreen.tsx` test harness uses `expo-speech-recognition` and is selected only when building with `EXPO_PUBLIC_SPEECH_TEST=1`. Set `KHATEER_SPEECH_TEST=1` for Expo prebuild to give the test app its own package ID (`com.khateerai.speechtest`), so it can be installed beside KHATEER AI. The default test mode permits the native system recognizer to use the internet; the operating-system provider may still choose on-device processing. The optional on-device-only mode requires installed language models. The harness displays the selected service, reported locales, interim and final results, events, and an approximate latency from speech detection to the first partial result. This test screen makes no DeepSeek requests.

The app records mono, 16 kHz WAV locally and sends a new audio segment to the local proxy every 15 seconds, then submits the final segment when recording stops. Recording starts without depending on network availability; the proxy forwards each segment to DeepSeek Speech-to-Text and the DeepSeek assistant, keeping the API key out of the mobile app. The app displays the Arabic translation and explanation, answers questions from the current transcript, and summarizes it on request. DeepSeek's ASR endpoint does not stream partial results, so the UI updates as each segment finishes. Production builds need an HTTPS backend URL. Android builds also use an Aliyun Google Maven mirror so required AndroidX packages can be fetched from networks where `dl.google.com` times out.

## Commands

- `npm run start` — start Expo Metro
- `npm run android` — build and run the Android app
- `npm run ios` — build and run the iOS app (requires macOS/Xcode)
- `npm run api` — run the local DeepSeek ASR proxy
- `npm run typecheck` — check TypeScript
