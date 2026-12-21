# AI tutor speech provider

Tutor speech uses `fish-audio/s2.1-pro-free:free` through OpenRouter's `/api/v1/audio/speech` endpoint. The server requests MP3 and forwards it as `audio/mpeg`; the browser decodes the compressed audio without a fixed PCM sample rate or WAV wrapper.

The request explicitly selects **Sarah**, Fish Official's female voice, using voice ID `933563129e564b19a115bedd57b7406a`. This server-owned selection applies to every chunk and audio retry; browser voice overrides are ignored. Voice profile: https://fish.audio/m/933563129e564b19a115bedd57b7406a/. HeyGen's `nadine` and Verba's language-specific voice IDs are not sent. Requests are restricted to the Fish Audio provider and do not configure a paid fallback. The existing `OPENROUTER_API_KEY` is required; no additional environment variables or migrations are needed. Microphone transcription continues to use `openai/whisper-large-v3-turbo`.

Only completed, saved assistant messages from conversations owned by the authenticated user can be spoken, after course access is checked. Ordered chunks, cancellation, the 60-second deadline, one retry for temporary HTTP 502/503/504 errors, and safe rate-limit errors are retained. Empty audio and responses with an unexpected audio format are rejected. The handler uses the shared logger without recording keys or speech text.

The public free model is intended for testing and low-volume applications; it does not guarantee production latency or availability. Its current documented example requests MP3 without a voice ID: https://openrouter.ai/fish-audio/s2.1-pro-free:free (checked December 1, 2026).

This checkout contained the earlier HeyGen implementation when this replacement was applied. The previously discussed Verba adapter and language-selector files were absent; this change does not recreate them or claim that those earlier changes are present.

## Validation

The 41 focused voice tests passed across the handler, constants, frontend service, conversation lifecycle, and audio engine. A live request with a generic sentence returned HTTP 200, `audio/mpeg`, and 53,079 bytes; no course or learner content was sent. No deployment or authenticated end-to-end browser call was performed. A strict TypeScript check including the handler was blocked by diagnostics in the unchanged `auth.ts`, `heal-user.ts`, and `rpc-types.ts` dependencies; it reported no diagnostics in the changed voice files.

A separate live request explicitly selecting Sarah on the free model returned HTTP 200, `audio/mpeg`, and 58,095 bytes. This verifies that the endpoint accepts her voice ID and returns audio; audible identity, naturalness, and Tamil/Kannada pronunciation have not been verified. Setting a female voice does not fix automatic transcription language detection.

## English voice conversations

Voice mode is explicitly configured for English. Transcription sends `language=en`, temperature 0, an English course-question prompt, and `verbose_json`. If the provider reports a different language, the handler returns a clear English retry message instead of passing that transcript into chat. Providers that omit language metadata remain compatible. This language hint guides recognition; it cannot recover inaudible speech or guarantee transcription accuracy.

Voice answer generation explicitly requires English even when earlier conversation history is in another language, and asks for an English clarification when the question is unclear. Ordinary text chat is unaffected. Fish receives an instruction to read the supplied English answer without translation, using Sarah. Old saved messages are not translated or rewritten; start a new voice question to receive a fresh English answer. A previously saved non-English answer should not be replayed to test this fix, because speech synthesis reads saved text rather than regenerating it.

English-fix validation: 94 tests passed across transcription/speech, chat generation, configuration, and the voice lifecycle. A live round trip generated Sarah audio from a generic English water-flow question (HTTP 200), then transcribed it with the new English parameters (HTTP 200, `language: en`, expected English topic present). No learner recording was used. This does not establish real microphone accuracy for every accent or noisy environment; an authenticated browser microphone call and QA deployment remain unverified.
