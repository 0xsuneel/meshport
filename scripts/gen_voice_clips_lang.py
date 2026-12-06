# Generates public/voice/<lang>1/*.mp3 - the Hindi, Spanish, French and
# Portuguese voice alert phrases (src/lib/voiceLangs.ts lists them).
#
#   pip install sherpa-onnx numpy ; apt install espeak-ng ffmpeg
#   (Kokoro v1.0 model: see scripts/gen_voice_clips.py)
#   npx tsx scripts/dump_voice_texts.ts es > /tmp/es.json
#   python3 scripts/gen_voice_clips_lang.py kokoro-multi-lang-v1_0 es /tmp/es.json public/voice/es1
#
# Kokoro reads its phonemes from a word list. The model's own lists are
# English and Chinese only, so this builds one for the language with
# espeak-ng (the phonemizer Kokoro was trained with for these languages),
# keeping the symbols the model knows. Voices (Kokoro v1.0, Apache 2.0):
# hi hm_psi, es ef_dora, fr ff_siwis, pt pf_dora. "MeshPort" is said "Mesport".
import sys, os, re, json, subprocess, tempfile, numpy as np, sherpa_onnx
M, LANG, TEXTS, OUT = sys.argv[1:5]
VOICE = {"hi": ("hi", 34), "es": ("es", 28), "fr": ("fr-fr", 30), "pt": ("pt-br", 42)}
# Words said differently on their own than espeak reads them alone ("e" in Portuguese is "i", not the letter).
OVERRIDE = {"pt": {"e": "/i", "recebido": "/hesebˈidu"}}
BRAND = {"hi": "मेसपोर्ट", "es": "mesport", "fr": "messporte", "pt": "/mˈɛspɔɾt"}  # "/…": phonemes as they are
ESPEAK, SID = VOICE[LANG]
SID = int(os.environ.get("SID", SID))  # try another Kokoro voice
SPEED = float(os.environ.get("SPEED", "1.0"))  # a clip that comes out unclear can be re-made a little slower
os.makedirs(OUT, exist_ok=True)
clips = json.load(open(TEXTS, encoding="utf-8"))
tokens = {l.split()[0] for l in open(f"{M}/tokens.txt", encoding="utf-8") if l.strip() and len(l.split()) == 2}
E2M = [("a^ɪ", "I"), ("a^ʊ", "W"), ("d^z", "ʣ"), ("d^ʒ", "ʤ"), ("e^ɪ", "A"), ("o^ʊ", "O"), ("ə^ʊ", "Q"),
       ("s^s", "S"), ("t^s", "ʦ"), ("t^ʃ", "ʧ"), ("ɔ^ɪ", "Y")]

def phonemes(word):
    if word.startswith("/"): return [ch for ch in word[1:] if ch in tokens]
    p = subprocess.run(["espeak-ng", "-q", "--ipa", "--tie=^", "-v", ESPEAK, word], capture_output=True, text=True, check=True).stdout
    p = re.sub(r"\([a-z-]+\)", "", p).strip()
    for a, b in E2M: p = p.replace(a, b)
    p = p.replace("^", "").replace(" ", "").replace("\n", "")
    kept = [ch for ch in p if ch in tokens]
    return kept

words = set()
for text in clips.values():
    for w in re.findall(r"[^\s,.]+", text):
        words.add(w)
lex = {}
for w in sorted(words):
    ph = phonemes(BRAND[LANG] if w.lower() == "meshport" else OVERRIDE.get(LANG, {}).get(w.lower(), w))
    if not ph: print("no phonemes for", w); continue
    for v in {w, w.lower(), w.capitalize()}: lex[v] = ph
    for part in w.split("-"):
        if part and part.lower() not in lex: lex[part.lower()] = phonemes(part)
lf = tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8")
for w, ph in lex.items(): lf.write(f"{w} {' '.join(ph)}\n")
lf.close()
tts = sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(model=sherpa_onnx.OfflineTtsModelConfig(
    kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(model=f"{M}/model.onnx", voices=f"{M}/voices.bin", tokens=f"{M}/tokens.txt",
        data_dir=f"{M}/espeak-ng-data", lexicon=lf.name, dict_dir=f"{M}/dict", lang="en-us"), num_threads=4)))
only = set(sys.argv[5].split(",")) if len(sys.argv) > 5 else None
for name, text in clips.items():
    if only and name not in only: continue
    a = tts.generate(text, sid=SID, speed=SPEED)
    x = np.array(a.samples, dtype=np.float32)
    if not len(x): raise SystemExit(f"empty clip {name}: {text}")
    env = np.abs(x); idx = np.where(env > 0.015 * env.max())[0]
    pad = int(0.03 * a.sample_rate)
    x = x[max(0, idx[0]-pad): min(len(x), idx[-1]+pad)]
    x = x / np.abs(x).max() * 10 ** (-1/20)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(a.sample_rate), "-ac", "1", "-i", "-",
                    "-ar", "24000", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "48k", f"{OUT}/{name}.mp3"], input=x.tobytes(), check=True)
os.unlink(lf.name)
print(LANG, len(clips), "clips")
