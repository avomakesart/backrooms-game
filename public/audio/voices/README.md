# Voice lines

Recordings in this folder are spoken by the things in the Backrooms. The game
processes every take (pitched down, tape wobble, muffled with distance,
reverb, panned to where the monster is, sometimes stuttered or reversed), so
record them **clean and dry** — no effects.

Any line without a recording falls back to synthesized whisper-babble.

## Lines

| id              | say                         | who uses it                         |
| --------------- | --------------------------- | ----------------------------------- |
| `hello`         | "hello?"                    | the figure that watches you         |
| `are_you_there` | "are you still there?"      | the figure / random, far away       |
| `help_me`       | "help me"                   | the figure                          |
| `come_back`     | "come back"                 | the figure, when you run from it    |
| `i_see_you`     | "I can see you"             | The Stretched Man, when unobserved  |
| `dont_look`     | "don't look at me"          | The Stretched Man                   |
| `its_okay`      | "it's okay... come here"    | The Stretched Man                   |
| `whisper`       | 2–3 s of unintelligible whispering | everyone / ambient           |

## How to add them

1. Record each line as a separate file. 2–3 takes per line make it less repetitive.
2. Name them `<id>.mp3`, `<id>_2.mp3`, … and put them here.
3. List them in `manifest.json`:

```json
{
  "hello": ["hello.mp3", "hello_2.mp3"],
  "dont_look": ["dont_look.mp3"],
  "whisper": ["whisper.mp3", "whisper_2.mp3", "whisper_3.mp3"]
}
```

## Ambience beds

Long, continuous recordings (a crowd murmur, distant talking) aren't lines —
they go under `beds` in the manifest and are looped. `murmur` swells during
random events, in the Grin's darkness, during the Stretched Man and in chases:

```json
{ "beds": { "murmur": "murmur_loop.mp3" } }
```

Make loops seamless before adding them (crossfade the end into the start).

## Recording tips

- **Whisper or speak very softly, close to the mic** (10–15 cm). Calm and flat
  is scarier than acting scared — like someone imitating a voice they heard once.
- Quiet room; trim silence at the start and end (the game times lines from the first sample).
- Mono, 44.1 kHz, MP3 ~128 kbps (or `.ogg` — just list the right filename). Peaks around −6 dB.
- Keep lines short: 0.5–2.5 s. Longer whispers are fine for `whisper`.
- A phone voice memo is good enough; convert with
  `ffmpeg -i in.m4a -ac 1 -ar 44100 -b:a 128k hello.mp3`.
