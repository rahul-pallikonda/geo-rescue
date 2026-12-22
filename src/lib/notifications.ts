import { EmergencyType, ResponderRole } from "./types";

export const EMERGENCY_TARGET_ROLES: Record<EmergencyType, ResponderRole[]> = {
  fire: ["fire_rescue", "coordinator"],
  flood: ["flood_rescue", "ngo_relief", "coordinator"],
  medical: ["paramedic", "coordinator"],
  earthquake: ["fire_rescue", "paramedic", "ngo_relief", "coordinator"],
  stranded: ["flood_rescue", "ngo_relief", "fire_rescue", "coordinator"],
  other: [
    "coordinator",
    "fire_rescue",
    "ngo_relief",
    "paramedic",
    "flood_rescue",
  ],
};

export const ROLE_LABEL: Record<ResponderRole, string> = {
  fire_rescue: "Fire Station / Fire Rescue",
  ngo_relief: "NGO / Relief",
  paramedic: "Medical / Paramedic",
  flood_rescue: "Flood Boat Rescue",
  coordinator: "Command HQ",
};

export function isAlertRelevantToRole(
  emergencyType: EmergencyType,
  role: ResponderRole
): boolean {
  return EMERGENCY_TARGET_ROLES[emergencyType].includes(role);
}

export function describePrimaryTarget(emergencyType: EmergencyType): string {
  const primary = EMERGENCY_TARGET_ROLES[emergencyType][0];
  return ROLE_LABEL[primary] ?? "Emergency Dispatch";
}

export function playAlertTone(): void {
  if (typeof window === "undefined") return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playBeep = (startOffset: number, freq: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.14, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + 0.24);
    };

    playBeep(0, 880);
    playBeep(0.28, 1046.5);
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Browser autoplay policy may block audio until user interaction
  }
}
