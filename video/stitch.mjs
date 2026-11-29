// Turns record.mjs output into out/flag-lens-demo.mp4: cuts each beat's footage from its
// tab's video, lays that beat's narration over it, and burns in captions.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const { files, timeline } = JSON.parse(readFileSync("out/timeline.json", "utf8"));
const durations = JSON.parse(readFileSync("out/audio/durations.json", "utf8"));
const beats = JSON.parse(readFileSync("beats.json", "utf8"));
const LEAD = 0.5;
const ff = (...args) => execFileSync("ffmpeg", ["-y", "-v", "error", ...args], { stdio: "inherit" });
mkdirSync("out/seg", { recursive: true });

// 1. Footage: one normalized clip per timeline span, concatenated in order.
const clips = timeline.map((s, i) => {
  const out = `out/seg/v${String(i).padStart(2, "0")}.mp4`;
  ff("-ss", s.start.toFixed(3), "-i", files[s.page], "-t", (s.end - s.start).toFixed(3),
    "-vf", "fps=30,scale=1920:1080,format=yuv420p", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", out);
  return out;
});
writeFileSync("out/seg/video.txt", clips.map((c) => `file '${c.replace("out/seg/", "")}'`).join("\n"));
ff("-f", "concat", "-safe", "0", "-i", "out/seg/video.txt", "-c", "copy", "out/seg/video.mp4");

// 2. Audio + captions: each beat's line starts LEAD s into the beat's footage.
const clipLen = (c) => +execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", c]).toString();
const beatLen = {};
timeline.forEach((s, i) => { beatLen[s.beat] = (beatLen[s.beat] ?? 0) + clipLen(clips[i]); });
const order = [...new Set(timeline.map((s) => s.beat))];
const srt = [];
let at = 0, n = 1;
const stamp = (s) => new Date(s * 1000).toISOString().slice(11, 23).replace(".", ",");
const audios = order.map((id) => {
  const out = `out/seg/a-${id}.wav`;
  ff("-i", `out/audio/${id}.mp3`, "-af", `adelay=${LEAD * 1000}:all=1,apad,atrim=0:${beatLen[id].toFixed(3)}`, "-ar", "48000", "-ac", "2", out);
  // Split the line into sentences, timed by length across the spoken duration.
  const say = beats.find((b) => b.id === id).say;
  const parts = say.match(/[^.!?:]+[.!?:]?/g).map((p) => p.trim()).filter(Boolean);
  const chars = parts.reduce((a, p) => a + p.length, 0);
  let t0 = at + LEAD;
  for (const p of parts) {
    const len = durations[id] * (p.length / chars);
    srt.push(`${n++}\n${stamp(t0)} --> ${stamp(t0 + len)}\n${p}\n`);
    t0 += len;
  }
  at += beatLen[id];
  return out;
});
writeFileSync("out/seg/audio.txt", audios.map((a) => `file '${a.replace("out/seg/", "")}'`).join("\n"));
ff("-f", "concat", "-safe", "0", "-i", "out/seg/audio.txt", "-c", "copy", "out/seg/audio.wav");
writeFileSync("out/captions.srt", srt.join("\n"));

// 3. Mux, burning captions in (YouTube viewers often watch muted).
const style = "FontName=Segoe UI,FontSize=11,PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,BackColour=&H99000000,BorderStyle=4,Outline=0,Shadow=0,MarginV=16";
ff("-i", "out/seg/video.mp4", "-i", "out/seg/audio.wav", "-vf", `subtitles=out/captions.srt:force_style='${style}'`,
  "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", // YouTube-level speech loudness
  "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart", "-shortest", "out/flag-lens-demo.mp4");
console.log(`out/flag-lens-demo.mp4  ${clipLen("out/flag-lens-demo.mp4").toFixed(1)}s`);
