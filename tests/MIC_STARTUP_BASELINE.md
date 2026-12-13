# Android microphone startup baseline

Approved baseline from the shared permission preflight in `351c1a7`. Raw measurements and the historical comparison are in [mic-startup-baseline.csv](fixtures/mic-startup-baseline.csv).

Use the same Android device, build type, granted microphone permission, and measurement method for each comparison. On the Android API 36 emulator, run at least ten starts per screen and engine. Test LiveTranslate on Direct Translation and the assistant screen, and Qwen ASR on the assistant screen. Record any runs with a fresh permission request separately.

- Put an Android log marker immediately before the ADB input gesture. Measure actual Android recording registration using the matching microphone event in `dumpsys audio`. The approved LiveTranslate ranges were 67–185 ms on Direct Translation and 64–213 ms with the assistant. All 20 starts were below 300 ms.
- Measure the layout of the changed microphone control independently. The observed marker-to-layout ranges were 42–72 ms on Direct Translation and 37–52 ms with the assistant. The limit is 100 ms.
- Separately record the press event, call to native capture, first PCM callback, and WebSocket `session.updated`. In the approved LiveTranslate runs, the median press-to-native-call time was 1 ms on both screens. First PCM arrived after 189–320 ms and 184–247 ms respectively, measured from the press event. It arrived before socket readiness in every run.
- Compare medians and ranges with the fixture. Investigate regressions in Android capture or PCM delivery separately from network variation. Check on the target phone with speech starting immediately after the first press to detect missing initial words.

The automated tests in `qwen-speech-start.test.mjs` cover both cloud engines and verify that a pending authentication or connection does not hold up microphone capture, and that the first buffered audio arrives at the socket in order. The millisecond targets require an Android run and cannot be measured in those tests.
