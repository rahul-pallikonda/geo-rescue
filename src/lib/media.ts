export const MAX_VOICE_DATA_LENGTH = 1_500_000;
export const MAX_VOICE_DURATION_SEC = 45;

const SAFE_AUDIO_DATA_URL_RE =
  /^data:audio\/(webm|ogg|mp4|mpeg|mp3|wav|aac|x-m4a|3gpp)(?:;\s*[a-z0-9._-]+=[a-z0-9._-]+)*;base64,[A-Za-z0-9+/=]+$/i;

/** Returns true when value is a bounded, base64-encoded audio data URL. */
export function isSafeAudioDataUrl(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_VOICE_DATA_LENGTH &&
    SAFE_AUDIO_DATA_URL_RE.test(value)
  );
}

/** Formats a duration in seconds as M:SS (e.g. 0:14). */
export function formatAudioDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) {
    return "0:00";
  }
  const rounded = Math.round(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/** Converts a Blob or File into a base64 data URL. */
export function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Could not encode audio clip."));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("Audio read failed."));
    reader.readAsDataURL(blob);
  });
}
