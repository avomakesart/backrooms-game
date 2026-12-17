// Voice lines spoken by the things in the Backrooms.
//
// Drop recordings into /public/audio/voices/ and list them in manifest.json
// there (see public/audio/voices/README.md). Lines without files fall back to
// synthesized whisper-babble, so the game works before anything is recorded.
// Several takes per line are supported — one is picked at random.

export type VoiceLine =
  "hello" | "are_you_there" | "help_me" | "come_back" | "i_see_you" | "dont_look" | "its_okay" | "whisper"

export const VOICE_LINES: Record<VoiceLine, string> = {
  hello: "hello?",
  are_you_there: "are you still there?",
  help_me: "help me",
  come_back: "come back",
  i_see_you: "I can see you",
  dont_look: "don't look at me",
  its_okay: "it's okay... come here",
  whisper: "(unintelligible whispering)",
}

export const VOICE_BASE_URL = "/audio/voices"

/** looping ambience beds, e.g. murmuring "behind the walls" */
export type BedId = "murmur"

export type VoiceManifest = Partial<Record<VoiceLine, string[]>> & {
  beds?: Partial<Record<BedId, string>>
}

let manifest: Promise<VoiceManifest> | null = null

/** Fetched once per page load; a missing or broken manifest means "no recordings". */
export function loadVoiceManifest(): Promise<VoiceManifest> {
  if (!manifest) {
    manifest = fetch(`${VOICE_BASE_URL}/manifest.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .then((m: unknown) => (m && typeof m === "object" ? (m as VoiceManifest) : {}))
      .catch(() => ({}))
  }
  return manifest
}

const SAFE_FILE = /^[\w.-]+$/

export async function bedUrl(id: BedId): Promise<string | null> {
  const f = (await loadVoiceManifest()).beds?.[id]
  return typeof f === "string" && SAFE_FILE.test(f) ? `${VOICE_BASE_URL}/${f}` : null
}

export async function voiceUrls(id: VoiceLine): Promise<string[]> {
  const files = (await loadVoiceManifest())[id]
  if (!Array.isArray(files)) return []
  return files.filter((f) => typeof f === "string" && SAFE_FILE.test(f)).map((f) => `${VOICE_BASE_URL}/${f}`)
}
