For sound effects on HAT+ and Lyra, use the host speaker. Register once before requesting info.
Read the nested capabilities object. Call playEffect() on the intended interaction.

```js
const hardwareType = "whisplay_app_hardware";
let speaker;
window.addEventListener("message", ({source, data}) => {
  if (source === parent && data?.type === hardwareType && data.event === "ready") {
    speaker = data.capabilities.speaker;
  }
});
parent.postMessage({type: hardwareType, action: "info"}, "*");
function playEffect() {
  if (speaker) parent.postMessage({type: hardwareType, action: "tone", frequency: 660, durationMs: 160}, "*");
}
```

Use integer frequency and optional endFrequency (60–3000 Hz), and integer durationMs (60–500).
Optional per-note fields are waveform ("sine", "triangle", "square", "sawtooth"), volume
(0–1 relative to the safe host maximum), and integer attackMs and releaseMs (nonnegative,
sum at most durationMs). For a sequence, replace the note fields with notes, an array of
1–8 note objects totaling at most 2000 ms. Send the entire effect in one request.
Wait for tone_finished before another effect and space starts by at least 100 ms.
On Lyra use only host tones. Never initialize browser audio on a button press.
