"""Downloads the piano samples into dist/instruments/piano/.

Fracture ships no audio. Its piano is Alexander Holm's Salamander Grand Piano (CC BY 3.0), as
published in the Tone.js audio repository: one sample every minor third from A0 to C8. Run this
once; the files are about 2 MB and are not committed.

Usage: python3 tools/fetch_piano.py
"""
import json
import sys
import urllib.request
from pathlib import Path

SOURCE = 'https://raw.githubusercontent.com/Tonejs/audio/master/salamander/'
TARGET = Path(__file__).resolve().parent.parent / 'dist' / 'instruments' / 'piano'
NOTES = {'C': 0, 'Ds': 3, 'Fs': 6, 'A': 9}


def names():
    yield 'A0', 21
    for octave in range(1, 8):
        for note in ('C', 'Ds', 'Fs', 'A'):
            yield f'{note}{octave}', 12 * (octave + 1) + NOTES[note]
    yield 'C8', 108


def main():
    TARGET.mkdir(parents=True, exist_ok=True)
    samples = []
    for name, midi in names():
        file = TARGET / f'{name}.mp3'
        if not file.exists() or file.stat().st_size == 0:
            print(f'Downloading {name}.mp3', flush=True)
            with urllib.request.urlopen(SOURCE + f'{name}.mp3', timeout=60) as response:
                file.write_bytes(response.read())
        samples.append({'file': file.name, 'midi': midi})
    manifest = {'name': 'Salamander Grand Piano (Alexander Holm, CC BY 3.0)',
                'source': SOURCE, 'license': 'https://creativecommons.org/licenses/by/3.0/', 'samples': samples}
    (TARGET / 'manifest.json').write_text(json.dumps(manifest, indent=1))
    print(f'Done: {len(samples)} piano samples in {TARGET}')


if __name__ == '__main__':
    try:
        main()
    except OSError as error:
        sys.exit(f'Could not download the piano samples: {error}')
