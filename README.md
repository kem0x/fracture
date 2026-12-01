# Fracture

A browser studio for chopping drum breaks and writing hooks around them. Slice a break on its hits,
rearrange and roll the slices on a step grid, write melodies and chords in key, arrange it all on a
timeline, and export a WAV. Everything runs in the browser; a small Python server saves your
sessions and keeps your audio library.

![The arrangement with a hook open in the piano roll](docs/screenshots/arrange.png)

No samples or songs ship with Fracture. Bring in your own breaks; the server makes a short
synthesized break on first start so there is something to chop right away.

## Run it

You need Python 3.10 or newer and a recent Chrome, Edge or Firefox.

```sh
git clone https://github.com/kem0x/fracture.git
cd fracture
python3 tools/fetch_piano.py      # optional: downloads the piano samples (about 2 MB)
python3 server.py
```

Open <http://localhost:7862>. Sessions and audio are saved in `data/` next to `server.py`.

With Docker:

```sh
docker compose up --build
```

The image downloads the piano while it builds. Data lives in `./data`.

### Settings

All optional, set as environment variables:

| Variable | Default | What it does |
| --- | --- | --- |
| `FRACTURE_HOST` | `127.0.0.1` | Address to listen on. Use `0.0.0.0` to open Fracture to other devices on your network. |
| `FRACTURE_PORT` | `7862` | Port. |
| `FRACTURE_DATA` | `./data` | Folder for sessions, history and audio. |
| `FRACTURE_COMFY_URL` | not set | A ComfyUI server, such as `http://127.0.0.1:8188`. Turns on generation. |
| `FRACTURE_COMFY_WORKFLOW` | not set | The ComfyUI workflow (API format) used for generation. |

The server has no login. Keep it on your own machine or a network you trust.

## What it does

- **Chop editor.** A break splits into 16 slices that snap to its drum hits. Paint slices onto a
  32-step grid, set each hit's length, roll (×2 to ×8), pitch, level and direction, or start from a
  move: Original, Shuffle, Snare roll, Stutter, Half-time. Q W E R T Y U I and A S D F G H J K play
  the slices.
- **Piano roll.** Notes snap to the session's key and scale, with a chord track above the
  arrangement. Record from your computer keyboard while a clip loops.
- **Arrangement.** Sections, clips that share one pattern (edit once, every copy follows, or make a
  copy separate), audio clips, loop regions, undo and redo.
- **Sounds.** Grand piano (sampled, see below), glass bell, soft FM bell, candy pluck, hollow
  guitar, accordion, chip lead, supersaw, sub bass, electric bass, growl bass, Reese bass, air pad,
  tambourine and reverse swell. Every sound except the piano is synthesized in the browser.
- **Mix.** Level, pan, filter, drive, reverb and echo per track, then glue compression and a
  limiter on the master. Export the song or the loop as a WAV.
- **Sessions.** Several sessions, saved on the server as you work, with older versions kept in
  `data/projects/history`. If another tab saved the same session in the meantime, Fracture asks
  before overwriting it. If the server is unreachable, changes stay in the browser.

The **?** button in the top bar lists all the keys.

![A cut-up of the starter break in the chop editor](docs/screenshots/chops.png)

![Choosing a chord for bar 11 from the chords in A minor](docs/screenshots/chords.png)

![The mixer](docs/screenshots/mix.png)

The screenshots show a demo session made only from the starter break and the built-in synths.

## Bringing in breaks

Open **Sounds** and choose **Bring in audio** (WAV, MP3, FLAC, OGG, M4A or AIFF), then drag the
sound onto a track or chop it into a drum pattern. Set **Break tempo** in the chop editor to the tempo
the break was played at, so the slices line up.

Kei Toriki has recorded live performances of the Amen and Think breaks and allows commercial and
non-commercial use, but asks people not to redistribute the recordings, so they are not included
here. You can download them from [his page](https://note.com/kei_toriki/n/n5bb4d7d28cd9?hl=en).

To keep a set of sounds in the library permanently, put WAV files in `data/kit/` together with a
`sample-kit.json` that lists them:

```json
[{"id": "my-break", "name": "My break", "kind": "sample", "role": "breaks", "bpm": 170, "duration": 5.6}]
```

Each `id` is the WAV's file name without `.wav`.

## The piano

The piano uses Alexander Holm's [Salamander Grand Piano](https://github.com/Tonejs/audio/blob/master/salamander/README)
(CC BY 3.0), one sample every minor third. `tools/fetch_piano.py` downloads it from the Tone.js
audio repository into `dist/instruments/piano/`. Without it, piano parts stay silent and Fracture
tells you how to install it.

## Generation with ComfyUI (optional)

Fracture can ask a ComfyUI server to make new source audio from a description: a drum break, a
bass phrase, pads, a full take, a whole song in any style, or one instrument. When generation is
on, a **Generate a new source** form appears in Sounds, and finished audio is downloaded into your
library.

Set `FRACTURE_COMFY_URL` and point `FRACTURE_COMFY_WORKFLOW` at a text-to-audio workflow saved in
ComfyUI's API format. Fracture fills in one text node (the description, section tags, length and
seed), optionally a sampler node (seed and steps), and the save nodes' file name prefix. By default
it expects those to be nodes `4`, `7`, `9` and `10` with the input names below. If your workflow
differs, add a `fracture` object to the workflow file:

```json
{
  "fracture": {
    "text": {"node": "4", "caption": "caption", "lyrics": "lyrics", "duration": "max_duration", "seed": "seed"},
    "sampler": {"node": "7", "seed": "seed", "steps": "steps"},
    "save": ["9", "10"],
    "steps": 30
  },
  "prompt": { "...": "the API-format graph exported from ComfyUI" }
}
```

Install `aiohttp` (`pip install aiohttp`) to see live progress while ComfyUI works. Generated
audio follows the terms of the model you use.

## Project files

A session is one JSON file in `data/projects/`: tempo, key, sections, chords, shared patterns
(drum chops or notes) and tracks of clips. **Download project file** and **Open a project file
here** in the session menu move sessions between machines.

## Development

The studio is plain JavaScript modules in `dist/js/`, with no build step. Run the tests with:

```sh
node --test
```

## Credits and license

- Code: MIT license, see [LICENSE](LICENSE).
- Interface font: Bricolage Grotesque, SIL Open Font License, see `dist/fonts/OFL.txt`.
- Piano samples (downloaded, not included): Alexander Holm, Salamander Grand Piano, CC BY 3.0.
