// The Anthropic API key is read from the EXPO_PUBLIC_ANTHROPIC_API_KEY env var.
// It is OPTIONAL: shot detection runs on-device by default (see src/vision/).
// This key is only used when the "Use Claude fallback" toggle is enabled.
// Set it in a local `.env` file (gitignored) — see `.env.example`.
//
// SECURITY NOTE: EXPO_PUBLIC_* values are still inlined into the app bundle at
// build time, so a shipped build can be extracted and the key read out. This
// keeps the key out of source control and lets you rotate it without touching
// code, but it is NOT safe for a public/production release. For that, proxy the
// Anthropic request through your own backend and keep the key server-side.
export const ANTHROPIC_API_KEY = process.env.EXPO_PUBLIC_ANTHROPIC_API_KEY ?? '';
