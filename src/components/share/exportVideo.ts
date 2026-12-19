// The replay as a file (8 Dec 2026). Frame by frame as H.264 in an MP4, which every app takes, encoded in the browser
// by Mediabunny (MPL-2.0, loaded only when a video is made). Where the browser cannot encode H.264 that way, or it
// stalls, the replay is recorded as it plays instead. A voice take goes in as its sound: AAC, or Opus where the browser
// has no AAC encoder.

export interface VideoJob {
  width: number;
  height: number;
  seconds: number;
  fps: number;
  /** Paints the frame at t seconds */
  paint: (ctx: CanvasRenderingContext2D, t: number) => void;
  onProgress: (stage: string, share: number) => void;
  cancelled: () => boolean;
  /** The film's sound from its first frame: a voice take */
  audio?: AudioBuffer | null;
}

export interface VideoFile {
  blob: Blob;
  /** "mp4" or "webm" */
  kind: string;
  /** How it was made, for the note under the button */
  how: "encoded" | "recorded";
  /** Sound was asked for and the browser could put none in */
  silent?: boolean;
}

class Stalled extends Error {}

/** A step with a time limit, so a browser whose encoder never answers falls back rather than hanging */
function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Stalled(`Timed out ${what}`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function encode(job: VideoJob, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): Promise<VideoFile | null> {
  const { Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource, canEncodeVideo, canEncodeAudio, Quality } = await within(import("mediabunny"), 20_000, "loading the encoder");
  if (!(await within(canEncodeVideo("avc", { width: job.width, height: job.height }), 8_000, "checking H.264"))) throw new Stalled("This browser has no H.264 encoder");
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  // 6 Mbps keeps thin lines and candle edges crisp
  const source = new CanvasSource(canvas, { codec: "avc", quality: new Quality({ bitrate: 6_000_000 }) });
  output.addVideoTrack(source, { frameRate: job.fps });
  let sound: InstanceType<typeof AudioBufferSource> | null = null;
  if (job.audio) {
    const options = { numberOfChannels: job.audio.numberOfChannels, sampleRate: job.audio.sampleRate };
    const codec = (await within(canEncodeAudio("aac", options), 5_000, "checking AAC")) ? "aac" : (await within(canEncodeAudio("opus", options), 5_000, "checking Opus")) ? "opus" : null;
    if (codec) {
      sound = new AudioBufferSource({ codec, quality: new Quality({ bitrate: 192_000 }) });
      output.addAudioTrack(sound);
    }
  }
  try {
    await within(output.start(), 8_000, "starting the file");
    if (sound && job.audio) {
      job.onProgress("Encoding the voice", 0);
      await within(sound.add(job.audio), 60_000, "encoding the voice");
    }
    // Half a second held on the last frame
    const frames = Math.ceil((job.seconds + 0.5) * job.fps);
    for (let f = 0; f < frames; f++) {
      if (job.cancelled()) {
        await output.cancel();
        return null;
      }
      job.paint(ctx, Math.min(job.seconds, f / job.fps));
      await within(source.add(f / job.fps, 1 / job.fps), 10_000, `encoding frame ${f}`);
      if (f % 15 === 0) {
        job.onProgress("Encoding", f / frames);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    job.onProgress("Finishing the file", 1);
    await within(output.finalize(), 30_000, "finishing the file");
    const buffer = (output.target as InstanceType<typeof BufferTarget>).buffer;
    if (!buffer) throw new Error("No video was made");
    return { blob: new Blob([buffer], { type: "video/mp4" }), kind: "mp4", how: "encoded", ...(job.audio && !sound ? { silent: true } : {}) };
  } catch (error) {
    void output.cancel().catch(() => undefined);
    throw error;
  }
}

/** The replay played into a recorder in its own time: MP4 where the browser records it, else WebM */
function record(job: VideoJob, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): Promise<VideoFile | null> {
  return new Promise((resolve, reject) => {
    if (typeof MediaRecorder === "undefined" || !canvas.captureStream) return reject(new Error("This browser can neither encode nor record the video"));
    const kinds = job.audio ? ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"] : ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];
    const type = kinds.find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) return reject(new Error("This browser can neither encode nor record the video"));
    const stream = canvas.captureStream(job.fps);
    // The voice plays into the recording, not the speakers
    let voice: AudioBufferSourceNode | null = null;
    let room: AudioContext | null = null;
    if (job.audio) {
      room = new AudioContext();
      const into = room.createMediaStreamDestination();
      voice = room.createBufferSource();
      voice.buffer = job.audio;
      voice.connect(into);
      into.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
    }
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
    const parts: Blob[] = [];
    recorder.ondataavailable = (event) => event.data.size && parts.push(event.data);
    recorder.onerror = () => reject(new Error("The recording failed"));
    let cancelled = false;
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      void room?.close();
      resolve(cancelled ? null : { blob: new Blob(parts, { type: type.split(";")[0] }), kind: type.includes("mp4") ? "mp4" : "webm", how: "recorded" });
    };
    job.paint(ctx, 0);
    recorder.start();
    voice?.start();
    const began = performance.now();
    const tick = () => {
      const t = (performance.now() - began) / 1000;
      if (job.cancelled()) {
        cancelled = true;
        recorder.stop();
        return;
      }
      job.paint(ctx, Math.min(job.seconds, t));
      job.onProgress("Recording as it plays", Math.min(1, t / (job.seconds + 0.5)));
      if (t >= job.seconds + 0.5) recorder.stop();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** Makes the video. Null when it was cancelled */
export async function makeVideo(job: VideoJob): Promise<VideoFile | null> {
  const canvas = document.createElement("canvas");
  canvas.width = job.width;
  canvas.height = job.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not draw the video");
  try {
    job.onProgress("Getting the encoder ready", 0);
    return await encode(job, canvas, ctx);
  } catch (error) {
    if (job.cancelled()) return null;
    console.warn("share video: frame-by-frame encoding failed, recording as it plays", error);
    return record(job, canvas, ctx);
  }
}

/** Saves a file through a link */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
