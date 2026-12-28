import { z } from "zod";

const hz = z.number().int().min(60).max(3000);
const envelope = z.number().int().min(0).max(500);
const noteSchema = z.object({
  frequency: hz,
  endFrequency: hz.optional(),
  durationMs: z.number().int().min(60).max(500),
  waveform: z.enum(["sine", "triangle", "square", "sawtooth"]).optional(),
  volume: z.number().min(0).max(1).optional(),
  attackMs: envelope.optional(),
  releaseMs: envelope.optional(),
}).transform(note => ({ ...note, endFrequency: note.endFrequency ?? note.frequency }));

type Note = z.output<typeof noteSchema>;
export type AppTone = Note | { notes: Note[] };

export function parseAppTone(data: { notes?: unknown }): AppTone | undefined {
  const sequence = data.notes === undefined ? [data] : data.notes;
  if (!Array.isArray(sequence) || !sequence.length || sequence.length > 8) return;
  const notes: Note[] = [];
  let duration = 0;
  for (const item of sequence) {
    const result = noteSchema.safeParse(item);
    if (!result.success) return;
    const note = result.data;
    duration += note.durationMs;
    if (duration > 2000 || (note.attackMs ?? 0) + (note.releaseMs ?? 0) > note.durationMs) return;
    notes.push(note);
  }
  return data.notes === undefined ? notes[0] : { notes };
}

// One bounded 48 kHz stereo S16_LE buffer per effect, including all transitions.
export function renderAppTone(tone: AppTone): Buffer {
  const notes = "notes" in tone ? tone.notes : [tone];
  const pcm = Buffer.alloc(notes.reduce((ms, note) => ms + note.durationMs, 0) * 48 * 4);
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
  let out = 0;
  for (const note of notes) {
    const count = note.durationMs * 48;
    const attack = Math.min(note.attackMs ?? 5, note.durationMs - (note.releaseMs ?? 0));
    const release = note.releaseMs ?? Math.min(45, note.durationMs - attack);
    const peak = 32767 * 0.32 * (note.volume ?? 1);
    let phase = 0;
    for (let i = 0; i < count; i++) {
      let wave: number;
      switch (note.waveform) {
        case "triangle": wave = 1 - 4 * Math.abs(phase - 0.5); break;
        case "square": wave = phase < 0.5 ? 1 : -1; break;
        case "sawtooth": wave = 2 * phase - 1; break;
        default: wave = Math.sin(2 * Math.PI * phase);
      }
      const gain = Math.min(1, attack ? i / (attack * 48) : 1, release ? (count - 1 - i) / (release * 48) : 1);
      const value = Math.round(peak * gain * wave);
      samples[out++] = value;
      samples[out++] = value;
      phase += (note.frequency + (note.endFrequency - note.frequency) * i / count) / 48000;
      if (phase >= 1) phase -= 1;
    }
  }
  return pcm;
}
