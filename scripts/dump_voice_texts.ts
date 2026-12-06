// Prints a language's voice clips and their words as JSON, for
// scripts/gen_voice_clips_lang.py:  npx tsx scripts/dump_voice_texts.ts es > es.json
import { clipTable, type ClipLang } from '../src/lib/voiceLangs'
const lang = process.argv[2] as ClipLang
if (!['hi', 'es', 'fr', 'pt'].includes(lang)) { console.error('usage: dump_voice_texts.ts hi|es|fr|pt'); process.exit(1) }
process.stdout.write(JSON.stringify(clipTable(lang), null, 1))
