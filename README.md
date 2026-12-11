# KHATEER AI

KHATEER AI is a private, single-owner Expo and React Native app for Arabic–Chinese conversation translation. The Android APK communicates directly with the hosted Supabase project and does not depend on this computer, Metro, or a local proxy.

## Features

- Live speech recognition with the phone's native recognizer (`expo-speech-recognition`), Arabic `ar-SA` and Simplified Chinese `zh-CN`, with partial words shown while speaking.
- DeepSeek streams an Arabic translation and a short explanation of each finalized phrase through a Supabase Edge Function. The DeepSeek key remains in Supabase secrets.
- Text translation, custom assistants, session context and focus tags, questions grounded in the saved conversation, session summaries, sharing, and persistent session history.
- Sessions and custom assistants are stored in Supabase Postgres under the app's private anonymous owner identity. No account registration screen is shown.
- Image translation is intentionally unavailable in this release.

## Supabase setup

1. Put the project's Supabase URL and publishable key in the local `.env` as `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
2. Keep `DEEPSEEK_API_KEY` in Supabase Edge Function secrets; never add it to an `EXPO_PUBLIC_` variable or to the APK.
3. Apply `supabase/migrations/202612090001_khateer_private_data.sql` to the linked project's production database.
4. Deploy the `assistant` Edge Function. It uses the stored `DEEPSEEK_API_KEY` and streams translation output to the app.
5. Enable anonymous sign-in in Supabase Auth. The app persists its private session locally; this is internal and does not add a login screen.

## Build an Android APK

Requirements: Node.js 24+, Java 17, Android SDK, and the Android licenses accepted.

```powershell
npm install
npx expo prebuild --platform android
Push-Location android
./gradlew.bat assembleRelease
Pop-Location
```

The release APK is generated under `android/app/build/outputs/apk/release/`. Copy it to `dist/KHATEER-AI.apk` for delivery. No local API process is needed after installation. Speech recognition availability and its online/offline behavior depend on the recognizer installed on the phone and its language/network setup. DeepSeek translation and Supabase history require internet access.

### Qwen LiveTranslate 3.8

The settings option for LiveTranslate uses the authenticated `qwen-livetranslate` Edge Function. Deploy that function separately from `qwen-asr` and `assistant`. It validates the caller with Supabase Auth before opening an upstream WebSocket. Set `ALIYUN_QWEN_LIVE_API_KEY` as a Supabase secret if LiveTranslate needs a different key from `ALIYUN_QWEN_ASR_API_KEY`. Optional secrets `ALIYUN_QWEN_LIVE_WORKSPACE` and `ALIYUN_QWEN_LIVE_REGION` must match the key. The default workspace and region are the project's existing Singapore configuration.

Each connection translates to one selected target language. Speaker labels are based on provider IDs within the connection. After a connection rotates or reconnects, new labels avoid assigning a previous speaker's identity without evidence.

## Development and checks

- `npm run start` starts Expo Metro for development only.
- `npm run typecheck` runs the TypeScript check.
- `npx supabase functions deploy assistant --project-ref abxyzpovqyodshlkqfmf --yes` deploys the hosted assistant function when the current Supabase CLI token has function-deploy access.

The `backend/` folder contains the former local proxy and is not used by the installed app.
