"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Camera,
  Compass,
  Database,
  MapPin,
  Mic,
  PhoneCall,
  Radio,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  Wifi,
  WifiOff,
} from "lucide-react";
import RescueMap, { MapHighlightTarget } from "./RescueMap";
import VictimProfilePanel from "./VictimProfilePanel";
import {
  EmergencyType,
  RescueResource,
  Severity,
  SosIncident,
  StorageBackend,
  VictimProfile,
} from "@/lib/types";
import {
  QueuedSosItem,
  cacheNearbyResources,
  dispatchOrQueueSos,
  flushOfflineSosQueue,
  getCachedResources,
  getQueuedSosItems,
} from "@/lib/offlineQueue";
import { DEFAULT_RESOURCES, haversineKm } from "@/lib/spatial";
import {
  EMERGENCY_HELPLINES,
  OFFLINE_EMERGENCY_GUIDES,
} from "@/lib/emergencyGuides";
import {
  MAX_VOICE_DATA_LENGTH,
  MAX_VOICE_DURATION_SEC,
  formatAudioDuration,
  isSafeAudioDataUrl,
  readBlobAsDataUrl,
} from "@/lib/media";
import { GeoFix, acquireAccuratePosition } from "@/lib/geolocation";

type VictimTab = "sos" | "map" | "guides" | "features" | "profile";

const VICTIM_PROFILE_STORAGE_KEY = "geo_rescue_victim_profile_v1";

const EMERGENCY_TYPES: Array<{ value: EmergencyType; label: string }> = [
  { value: "medical", label: "Medical" },
  { value: "flood", label: "Flood" },
  { value: "fire", label: "Fire" },
  { value: "earthquake", label: "Quake" },
  { value: "stranded", label: "Stranded" },
  { value: "other", label: "Other" },
];

const APP_FEATURES = [
  {
    id: "low-signal",
    title: "Works at 0–1 Bar & Offline Auto-Sync",
    badge: "Offline Queue",
    tagClass: "high",
    icon: WifiOff,
    description:
      "If your mobile signal drops or times out, Geo Rescue stores your SOS alert, GPS location, photo, and voice message safely on your device (IndexedDB) and automatically sends it the moment signal returns.",
  },
  {
    id: "instant-sos",
    title: "1-Tap Instant SOS & Detailed Reporting",
    badge: "Fast SOS",
    tagClass: "critical",
    icon: Send,
    description:
      "Send an emergency alert in one tap using your live GPS coordinates, or switch to Add Details to specify emergency type, severity, number of people, and landmark notes.",
  },
  {
    id: "voice-note",
    title: "Victim Voice Message (Up to 45s)",
    badge: "Low-Bitrate Audio",
    tagClass: "hospital",
    icon: Mic,
    description:
      "Record a live voice note with your phone microphone—or upload an audio clip—compressed for low-signal connections so responders can hear your exact situation immediately.",
  },
  {
    id: "photo",
    title: "Auto-Compressed Scene & Injury Photo",
    badge: "Low-Signal Media",
    tagClass: "shelter",
    icon: Camera,
    description:
      "Take a camera photo or pick one from your gallery. Geo Rescue automatically resizes and compresses the image on your device so it transmits smoothly over weak networks.",
  },
  {
    id: "callback",
    title: "1-Tap Responder Callback",
    badge: "Direct Call",
    tagClass: "rescued",
    icon: PhoneCall,
    description:
      "Enter your phone number in either Instant SOS or Add Details and responders receive a direct Call Victim button on both their dispatch cards and live map pins.",
  },
  {
    id: "spatial-map",
    title: "Nearest Shelters, Hospitals & Map Pin",
    badge: "Spatial Search",
    tagClass: "rescue_hub",
    icon: MapPin,
    description:
      "Find the closest shelters, hospitals, fire stations, and rescue hubs ranked by distance, cached for offline viewing. Tap anywhere on the map to adjust your SOS pin manually.",
  },
  {
    id: "offline-guides",
    title: "Offline Survival Guides & Helplines",
    badge: "Always Ready",
    tagClass: "medium",
    icon: BookOpen,
    description:
      "Access essential first-aid steps for floods, fires, earthquakes, and medical emergencies along with national emergency helpline numbers even with zero internet access.",
  },
  {
    id: "responder-room",
    title: "Live Responder Control Room & Routing",
    badge: "Dispatch Portal",
    tagClass: "fire_station",
    icon: Compass,
    description:
      "Responders receive role-matched alerts, blinking live SOS beacons, turn-by-turn navigation routes, audio/photo attachments, and Pending → Dispatched → Rescued status tracking.",
  },
] as const;

async function compressEmergencyImage(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read image file."));
      el.src = objectUrl;
    });

    const maxDim = 900;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas image processing unavailable.");
    }
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function VictimPortal() {
  const [activeTab, setActiveTab] = useState<VictimTab>("sos");
  const [isBrowserOnline, setIsBrowserOnline] = useState(true);
  const [simulateLowSignal, setSimulateLowSignal] = useState(false);

  const [backend, setBackend] = useState<StorageBackend>(
    "local-spatial-fallback"
  );
  const [postgisReady, setPostgisReady] = useState(false);

  const [lat, setLat] = useState(17.385);
  const [lng, setLng] = useState(78.4867);
  const [radiusKm, setRadiusKm] = useState(15);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [gpsStatus, setGpsStatus] = useState("Detecting GPS...");
  const [gpsAccuracyMeters, setGpsAccuracyMeters] = useState<number | null>(null);
  const [locationSource, setLocationSource] = useState<
    "default" | "gps" | "manual" | "search"
  >("default");
  const locationSourceRef = useRef<"default" | "gps" | "manual" | "search">(
    "default"
  );
  const lastGpsFixRef = useRef<GeoFix | null>(null);
  const gpsRequestIdRef = useRef(0);
  const [areaQuery, setAreaQuery] = useState("");
  const [areaResults, setAreaResults] = useState<
    Array<{ label: string; lat: number; lng: number }>
  >([]);
  const [searchingArea, setSearchingArea] = useState(false);
  const [sosMode, setSosMode] = useState<"quick" | "detailed">("quick");
  const [victimProfile, setVictimProfile] = useState<VictimProfile | null>(null);
  const [attachProfileToSos, setAttachProfileToSos] = useState(true);

  // SOS form state
  const [reporterName, setReporterName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [emergencyType, setEmergencyType] = useState<EmergencyType>("medical");
  const [severity, setSeverity] = useState<Severity>("critical");
  const [peopleCount, setPeopleCount] = useState(1);
  const [notes, setNotes] = useState("");
  const [imageData, setImageData] = useState<string | undefined>(undefined);
  const [imageLabel, setImageLabel] = useState<string>("");
  const [voiceData, setVoiceData] = useState<string | undefined>(undefined);
  const [voiceDurationSec, setVoiceDurationSec] = useState<number | undefined>(
    undefined
  );
  const [voiceLabel, setVoiceLabel] = useState<string>("");
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingStartMsRef = useRef<number>(0);
  const recordingCancelledRef = useRef<boolean>(false);
  const [submitting, setSubmitting] = useState(false);

  // Victim's own submitted/synced SOS receipts + nearby shelters
  const [resources, setResources] = useState<RescueResource[]>([]);
  const [highlightedTarget, setHighlightedTarget] =
    useState<MapHighlightTarget | null>(null);
  const [mySentIncidents, setMySentIncidents] = useState<SosIncident[]>([]);
  const [queuedItems, setQueuedItems] = useState<QueuedSosItem[]>([]);
  const [bannerMessage, setBannerMessage] = useState<{
    text: string;
    tone: "warning" | "success";
  } | null>(null);
  const [syncing, setSyncing] = useState(false);

  const effectiveOffline = !isBrowserOnline || simulateLowSignal;

  const refreshQueue = useCallback(async () => {
    const items = await getQueuedSosItems();
    setQueuedItems(items);
  }, []);

  const loadHealth = useCallback(async () => {
    if (effectiveOffline) return;
    try {
      const res = await fetch("/api/health");
      if (res.ok) {
        const data = (await res.json()) as {
          backend: StorageBackend;
          postgisReady: boolean;
        };
        setBackend(data.backend);
        setPostgisReady(data.postgisReady);
      }
    } catch {
      // Ignore while offline
    }
  }, [effectiveOffline]);

  const loadResources = useCallback(async () => {
    if (effectiveOffline) {
      const cached = await getCachedResources();
      if (cached && cached.resources.length > 0) {
        const recalculated = cached.resources
          .map((r) => ({
            ...r,
            distanceKm: haversineKm(lat, lng, r.lat, r.lng),
          }))
          .filter(
            (r) => categoryFilter === "all" || r.category === categoryFilter
          )
          .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0));
        setResources(recalculated);
        return;
      }
      setResources(
        DEFAULT_RESOURCES.map((r) => ({
          ...r,
          distanceKm: haversineKm(lat, lng, r.lat, r.lng),
        }))
          .filter(
            (r) => categoryFilter === "all" || r.category === categoryFilter
          )
          .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0))
      );
      return;
    }

    try {
      const params = new URLSearchParams({
        lat: String(lat),
        lng: String(lng),
        radiusKm: String(radiusKm),
        category: categoryFilter,
      });
      const res = await fetch(`/api/resources/nearby?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as {
          resources: RescueResource[];
          backend: StorageBackend;
        };
        setResources(data.resources);
        setBackend(data.backend);
        await cacheNearbyResources(lat, lng, data.resources);
      }
    } catch {
      const cached = await getCachedResources();
      if (cached) {
        setResources(cached.resources);
      }
    }
  }, [lat, lng, radiusKm, categoryFilter, effectiveOffline]);

  const handleSyncQueue = useCallback(
    async (silent = false) => {
      if (effectiveOffline) {
        if (!silent) {
          setBannerMessage({
            text: "Still in low-signal / offline mode. Restore signal to sync queued SOS alerts.",
            tone: "warning",
          });
        }
        return;
      }

      setSyncing(true);
      try {
        const result = await flushOfflineSosQueue({ simulateLowSignal });
        await refreshQueue();
        if (result.syncedCount > 0) {
          setMySentIncidents((prev) => [
            ...result.syncedIncidents,
            ...prev.filter(
              (p) => !result.syncedIncidents.some((s) => s.id === p.id)
            ),
          ]);
          setBannerMessage({
            text: `Signal restored! Automatically synced ${result.syncedCount} queued SOS alert${result.syncedCount > 1 ? "s" : ""} to Responders.`,
            tone: "success",
          });
        } else if (!silent && result.remainingCount === 0) {
          setBannerMessage({
            text: "All SOS alerts are synced with the rescue center.",
            tone: "success",
          });
        }
      } finally {
        setSyncing(false);
      }
    },
    [effectiveOffline, simulateLowSignal, refreshQueue]
  );

  useEffect(() => {
    setIsBrowserOnline(
      typeof navigator !== "undefined" ? navigator.onLine : true
    );
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    const onOnline = () => setIsBrowserOnline(true);
    const onOffline = () => setIsBrowserOnline(false);

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    refreshQueue();

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [refreshQueue]);

  const cleanupVoiceRecording = useCallback((cancel = false) => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (cancel) {
      recordingCancelledRef.current = true;
    }
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore stop errors during unmount
      }
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    return () => cleanupVoiceRecording(true);
  }, [cleanupVoiceRecording]);

  useEffect(() => {
    loadHealth();
    loadResources();
  }, [loadHealth, loadResources]);

  useEffect(() => {
    if (!effectiveOffline && queuedItems.length > 0) {
      handleSyncQueue(true);
    }
  }, [effectiveOffline, queuedItems.length, handleSyncQueue]);

  useEffect(() => {
    if (effectiveOffline || queuedItems.length === 0) return;
    const id = setInterval(() => {
      handleSyncQueue(true);
    }, 10_000);
    return () => clearInterval(id);
  }, [effectiveOffline, queuedItems.length, handleSyncQueue]);

  const applyGpsFix = useCallback((fix: GeoFix, isProgress = false) => {
    setLat(fix.lat);
    setLng(fix.lng);
    setGpsAccuracyMeters(fix.accuracyMeters);
    locationSourceRef.current = "gps";
    setLocationSource("gps");
    lastGpsFixRef.current = fix;
    if (isProgress && fix.isCoarse) {
      setGpsStatus(`Refining GPS (±${fix.accuracyMeters}m)...`);
    } else if (fix.isCoarse) {
      setGpsStatus(
        `Coarse network fix (±${fix.accuracyMeters}m) — verify pin or search area`
      );
    } else {
      setGpsStatus(`GPS locked (±${fix.accuracyMeters}m)`);
    }
  }, []);

  const runGpsDetection = useCallback(
    async (isBackground = false) => {
      if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
        setGpsStatus("Geolocation unsupported — search area or tap map");
        return null;
      }
      const reqId = ++gpsRequestIdRef.current;
      if (!isBackground) {
        locationSourceRef.current = "gps";
        setLocationSource("gps");
      }
      setGpsStatus("Acquiring high-accuracy GPS...");
      try {
        const fix = await acquireAccuratePosition({
          maxWaitMs: 10_000,
          desiredAccuracyMeters: 50,
          refineWindowMs: 3_500,
          onProgress: (partial) => {
            if (reqId !== gpsRequestIdRef.current) return;
            if (
              isBackground &&
              (locationSourceRef.current === "manual" ||
                locationSourceRef.current === "search")
            ) {
              return;
            }
            applyGpsFix(partial, true);
          },
        });
        if (reqId !== gpsRequestIdRef.current) return null;
        if (
          isBackground &&
          (locationSourceRef.current === "manual" ||
            locationSourceRef.current === "search")
        ) {
          return null;
        }
        applyGpsFix(fix, false);
        return fix;
      } catch (err) {
        if (reqId !== gpsRequestIdRef.current) return null;
        if (
          isBackground &&
          (locationSourceRef.current === "manual" ||
            locationSourceRef.current === "search")
        ) {
          return null;
        }
        const msg = err instanceof Error ? err.message : "GPS unavailable";
        setGpsStatus(`GPS unavailable (${msg}) — search area or tap map`);
        return null;
      }
    },
    [applyGpsFix]
  );

  function handleDetectGps() {
    void runGpsDetection(false);
  }

  async function resolveBestCoords(): Promise<{ targetLat: number; targetLng: number }> {
    if (
      locationSourceRef.current === "manual" ||
      locationSourceRef.current === "search"
    ) {
      return { targetLat: lat, targetLng: lng };
    }
    const recent = lastGpsFixRef.current;
    if (recent && !recent.isCoarse && Date.now() - recent.timestamp < 20_000) {
      return { targetLat: recent.lat, targetLng: recent.lng };
    }
    const fix = await runGpsDetection(false);
    if (fix) {
      return { targetLat: fix.lat, targetLng: fix.lng };
    }
    return { targetLat: lat, targetLng: lng };
  }

  async function handleSearchArea(e?: React.FormEvent) {
    e?.preventDefault();
    const q = areaQuery.trim();
    if (q.length < 2) return;
    if (effectiveOffline) {
      setBannerMessage({
        text: "Area search needs signal. Use Refresh GPS or tap directly on the map.",
        tone: "warning",
      });
      return;
    }
    setSearchingArea(true);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      if (!res.ok) {
        setBannerMessage({
          text: "Could not find that location. Try a nearby town/city or tap the map.",
          tone: "warning",
        });
        return;
      }
      const data = (await res.json()) as {
        results?: Array<{ label: string; lat: number; lng: number }>;
      };
      const items = data.results ?? [];
      setAreaResults(items);
      if (items.length === 0) {
        setBannerMessage({
          text: `No map results for "${q}". Try adding district/city or tap the map directly.`,
          tone: "warning",
        });
      }
    } catch {
      setBannerMessage({
        text: "Area search unavailable right now. Tap the map to set your exact pin.",
        tone: "warning",
      });
    } finally {
      setSearchingArea(false);
    }
  }

  const applyVictimProfile = useCallback((profile: VictimProfile | null) => {
    setVictimProfile(profile);
    try {
      if (profile) {
        localStorage.setItem(VICTIM_PROFILE_STORAGE_KEY, JSON.stringify(profile));
      } else {
        localStorage.removeItem(VICTIM_PROFILE_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota issues
    }
    if (profile) {
      setReporterName((prev) => (prev.trim() ? prev : profile.fullName));
      setContactPhone((prev) => (prev.trim() ? prev : profile.phone));
    }
  }, []);

  useEffect(() => {
    try {
      const cached = localStorage.getItem(VICTIM_PROFILE_STORAGE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as VictimProfile;
        if (parsed?.id && parsed?.fullName) {
          applyVictimProfile(parsed);
        }
      }
    } catch {
      // Ignore malformed cache
    }
  }, [applyVictimProfile]);

  useEffect(() => {
    if (effectiveOffline) return;
    fetch("/api/victim/me")
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: { authenticated?: boolean; victim?: VictimProfile | null } | null
        ) => {
          if (data?.authenticated && data.victim) {
            applyVictimProfile(data.victim);
          }
        }
      )
      .catch(() => {});
  }, [effectiveOffline, applyVictimProfile]);

  useEffect(() => {
    void runGpsDetection(true);
  }, [runGpsDetection]);

  async function submitSosPayload(fields: {
    reporterName: string;
    contactPhone: string;
    emergencyType: EmergencyType;
    severity: Severity;
    peopleCount: number;
    notes: string;
    targetLat: number;
    targetLng: number;
  }) {
    const clientId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `sos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const profileAttachment =
      victimProfile && attachProfileToSos
        ? {
            victimId: victimProfile.id,
            victimHeight: victimProfile.height || undefined,
            victimWeight: victimProfile.weight || undefined,
            emergencyContactName:
              victimProfile.emergencyContactName || undefined,
            emergencyContactPhone:
              victimProfile.emergencyContactPhone || undefined,
            bloodGroup: victimProfile.bloodGroup || undefined,
            medicalNotes: victimProfile.medicalNotes || undefined,
          }
        : {};

    const outcome = await dispatchOrQueueSos(
      {
        clientId,
        reporterName: fields.reporterName,
        contactPhone: fields.contactPhone,
        emergencyType: fields.emergencyType,
        severity: fields.severity,
        peopleCount: fields.peopleCount,
        notes: fields.notes,
        imageData,
        voiceData,
        voiceDurationSec,
        ...profileAttachment,
        lat: fields.targetLat,
        lng: fields.targetLng,
        clientCreatedAt: new Date().toISOString(),
      },
      { simulateLowSignal, timeoutMs: 4500 }
    );

    await refreshQueue();

    if (outcome.mode === "sent") {
      setMySentIncidents((prev) => [outcome.incident, ...prev]);
      setBannerMessage({
        text: `SOS sent to Responders! Nearest help: ${
          outcome.nearestResources[0]?.name ?? "Nearby Rescue Unit"
        } (${outcome.nearestResources[0]?.distanceKm ?? "?"} km away).`,
        tone: "success",
      });
    } else {
      setBannerMessage({
        text: `Saved offline in IndexedDB (${outcome.reason}). Auto-sends when signal returns.`,
        tone: "warning",
      });
    }

    setNotes("");
    setImageData(undefined);
    setImageLabel("");
    setVoiceData(undefined);
    setVoiceDurationSec(undefined);
    setVoiceLabel("");
  }

  async function handleInstantSos() {
    if (isRecordingVoice) {
      setBannerMessage({
        text: "Please stop or cancel your voice recording before sending SOS.",
        tone: "warning",
      });
      return;
    }
    setSubmitting(true);
    try {
      const { targetLat, targetLng } = await resolveBestCoords();
      await submitSosPayload({
        reporterName:
          reporterName.trim() || victimProfile?.fullName || "Quick SOS Victim",
        contactPhone: contactPhone.trim() || victimProfile?.phone || "",
        emergencyType: "other",
        severity: "critical",
        peopleCount: 1,
        notes: "Instant 1-tap location SOS (no form details entered)",
        targetLat,
        targetLng,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitSos(e: React.FormEvent) {
    e.preventDefault();
    if (isRecordingVoice) {
      setBannerMessage({
        text: "Please stop or cancel your voice recording before sending SOS.",
        tone: "warning",
      });
      return;
    }
    if (!reporterName.trim()) {
      setBannerMessage({
        text: "Please enter your name or identifier so rescue teams can locate you.",
        tone: "warning",
      });
      return;
    }

    setSubmitting(true);
    try {
      const coords =
        locationSourceRef.current === "default"
          ? await resolveBestCoords()
          : { targetLat: lat, targetLng: lng };
      await submitSosPayload({
        reporterName: reporterName.trim(),
        contactPhone: contactPhone.trim(),
        emergencyType,
        severity,
        peopleCount,
        notes: notes.trim(),
        targetLat: coords.targetLat,
        targetLng: coords.targetLng,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSelectPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setBannerMessage({
        text: "Please choose an image file (JPG, PNG, or WebP).",
        tone: "warning",
      });
      return;
    }
    try {
      const compressed = await compressEmergencyImage(file);
      if (compressed.length > 1_500_000) {
        setBannerMessage({
          text: "Image is still too large after compression. Please pick a smaller photo.",
          tone: "warning",
        });
        return;
      }
      const approxKb = Math.max(1, Math.round((compressed.length * 0.75) / 1024));
      setImageData(compressed);
      setImageLabel(`${file.name} (~${approxKb} KB compressed for low signal)`);
    } catch {
      setBannerMessage({
        text: "Unable to process that image file.",
        tone: "warning",
      });
    }
  }

  function handleStopVoiceRecording(cancel = false) {
    recordingCancelledRef.current = cancel;
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      cleanupVoiceRecording(cancel);
      setIsRecordingVoice(false);
      setRecordingSeconds(0);
    }
  }

  async function handleStartVoiceRecording() {
    if (isRecordingVoice) return;
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setBannerMessage({
        text: "Live microphone recording is unsupported in this browser. Use Upload Audio instead.",
        tone: "warning",
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordingCancelledRef.current = false;
      audioChunksRef.current = [];

      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/mp4",
      ];
      const supportedMime = preferredTypes.find(
        (t) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(t)
      );

      const recorder = supportedMime
        ? new MediaRecorder(stream, {
            mimeType: supportedMime,
            audioBitsPerSecond: 24_000,
          })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      recordingStartMsRef.current = Date.now();
      setRecordingSeconds(0);
      setIsRecordingVoice(true);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const elapsedSec = Math.max(
          1,
          Math.round((Date.now() - recordingStartMsRef.current) / 1000)
        );
        const chunks = [...audioChunksRef.current];
        const finalMime = recorder.mimeType || supportedMime || "audio/webm";
        const wasCancelled = recordingCancelledRef.current;

        if (recordingTimerRef.current) {
          clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
        if (mediaStreamRef.current) {
          for (const track of mediaStreamRef.current.getTracks()) {
            track.stop();
          }
          mediaStreamRef.current = null;
        }
        mediaRecorderRef.current = null;
        setIsRecordingVoice(false);
        setRecordingSeconds(0);

        if (wasCancelled || chunks.length === 0) return;

        try {
          const blob = new Blob(chunks, { type: finalMime });
          const dataUrl = await readBlobAsDataUrl(blob);
          if (!isSafeAudioDataUrl(dataUrl)) {
            setBannerMessage({
              text: "Recorded audio exceeds the 1-bar size limit or uses an unsupported format.",
              tone: "warning",
            });
            return;
          }
          const approxKb = Math.max(
            1,
            Math.round((dataUrl.length * 0.75) / 1024)
          );
          setVoiceData(dataUrl);
          setVoiceDurationSec(elapsedSec);
          setVoiceLabel(
            `Recorded voice SOS · ${formatAudioDuration(elapsedSec)} (~${approxKb} KB)`
          );
        } catch {
          setBannerMessage({
            text: "Failed to save recorded voice message.",
            tone: "warning",
          });
        }
      };

      recorder.start(250);
      recordingTimerRef.current = setInterval(() => {
        const secs = Math.floor(
          (Date.now() - recordingStartMsRef.current) / 1000
        );
        setRecordingSeconds(secs);
        if (secs >= MAX_VOICE_DURATION_SEC) {
          handleStopVoiceRecording(false);
        }
      }, 400);
    } catch (err) {
      cleanupVoiceRecording(true);
      setIsRecordingVoice(false);
      setRecordingSeconds(0);
      const msg =
        err instanceof Error ? err.message : "Microphone access denied";
      setBannerMessage({
        text: `Could not start voice recording (${msg}). You can upload an audio clip instead.`,
        tone: "warning",
      });
    }
  }

  async function handleSelectAudioFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("audio/")) {
      setBannerMessage({
        text: "Please select an audio file (WebM, MP3, M4A, OGG, or WAV).",
        tone: "warning",
      });
      return;
    }
    try {
      const dataUrl = await readBlobAsDataUrl(file);
      if (dataUrl.length > MAX_VOICE_DATA_LENGTH) {
        setBannerMessage({
          text: "Audio file is too large for low-signal transmission (max ~1.1 MB). Try a shorter clip.",
          tone: "warning",
        });
        return;
      }
      if (!isSafeAudioDataUrl(dataUrl)) {
        setBannerMessage({
          text: "Unsupported audio format. Please record directly or choose WebM/MP3/M4A/OGG/WAV.",
          tone: "warning",
        });
        return;
      }

      const probedDuration = await new Promise<number | undefined>((resolve) => {
        const audioEl = document.createElement("audio");
        audioEl.preload = "metadata";
        audioEl.onloadedmetadata = () => {
          const d = audioEl.duration;
          resolve(Number.isFinite(d) && d > 0 ? Math.round(d) : undefined);
        };
        audioEl.onerror = () => resolve(undefined);
        audioEl.src = dataUrl;
      });

      const approxKb = Math.max(1, Math.round((dataUrl.length * 0.75) / 1024));
      setVoiceData(dataUrl);
      setVoiceDurationSec(probedDuration);
      setVoiceLabel(
        `${file.name}${probedDuration ? ` · ${formatAudioDuration(probedDuration)}` : ""} (~${approxKb} KB)`
      );
    } catch {
      setBannerMessage({
        text: "Unable to read that audio file.",
        tone: "warning",
      });
    }
  }

  function renderVoiceField(inputId: string, labelText: string) {
    return (
      <div className="form-group">
        <label className="form-label" htmlFor={inputId}>
          {labelText}
        </label>
        <div
          className="media-action-row"
          style={{
            display: "flex",
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          {!isRecordingVoice ? (
            <>
              <button
                type="button"
                className="btn"
                onClick={handleStartVoiceRecording}
              >
                <Mic size={15} />
                {voiceData ? "Re-record Voice" : "Record Voice Message"}
              </button>
              <label
                htmlFor={inputId}
                className="btn"
                style={{ cursor: "pointer" }}
              >
                <Upload size={14} />
                Upload Audio
              </label>
              <input
                id={inputId}
                type="file"
                accept="audio/*"
                onChange={handleSelectAudioFile}
                style={{ display: "none" }}
              />
              {voiceData && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setVoiceData(undefined);
                    setVoiceDurationSec(undefined);
                    setVoiceLabel("");
                  }}
                >
                  <Trash2 size={14} />
                  Remove
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => handleStopVoiceRecording(false)}
              >
                <Square size={14} />
                Stop &amp; Attach ({formatAudioDuration(recordingSeconds)} /{" "}
                {formatAudioDuration(MAX_VOICE_DURATION_SEC)})
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => handleStopVoiceRecording(true)}
              >
                Cancel
              </button>
            </>
          )}
        </div>
        {isRecordingVoice && (
          <div
            className="muted"
            style={{
              marginTop: 6,
              color: "#b91c1c",
              display: "flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: "#ef4444",
                display: "inline-block",
              }}
            />
            Recording microphone audio (auto-compressed for 0–1 bar sync)...
          </div>
        )}
        {voiceLabel && !isRecordingVoice && (
          <div className="muted" style={{ marginTop: 6 }}>
            {voiceLabel}
          </div>
        )}
        {voiceData && !isRecordingVoice && (
          <audio
            controls
            src={voiceData}
            style={{ width: "100%", marginTop: 8, height: 38 }}
          />
        )}
      </div>
    );
  }

  function renderPhotoField(inputId: string, labelText: string) {
    return (
      <div className="form-group">
        <label className="form-label" htmlFor={inputId}>
          {labelText}
        </label>
        <div
          className="media-action-row"
          style={{
            display: "flex",
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <label
            htmlFor={inputId}
            className="btn"
            style={{ cursor: "pointer" }}
          >
            <Camera size={15} />
            {imageData ? "Change Photo" : "Add / Take Photo"}
          </label>
          <input
            id={inputId}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleSelectPhoto}
            style={{ display: "none" }}
          />
          {imageData && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setImageData(undefined);
                setImageLabel("");
              }}
            >
              <Trash2 size={14} />
              Remove
            </button>
          )}
        </div>
        {imageLabel && (
          <div className="muted" style={{ marginTop: 6 }}>
            {imageLabel}
          </div>
        )}
        {imageData && (
          <div style={{ marginTop: 8 }}>
            <img
              src={imageData}
              alt="Attached emergency scene preview"
              style={{
                width: "100%",
                maxHeight: 170,
                objectFit: "cover",
                borderRadius: 10,
                border: "1px solid var(--border)",
              }}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <img
              src="/geo-rescue-icon.png"
              alt="Geo Rescue logo"
              className="brand-logo"
            />
            <div>
              <h1>Geo Rescue — Victim SOS Portal</h1>
              <p>Emergency Help, Offline SOS Queue &amp; Nearby Shelters</p>
            </div>
          </div>

          <div className="status-controls">
            <span className={`pill ${effectiveOffline ? "offline" : "online"}`}>
              {effectiveOffline ? <WifiOff size={14} /> : <Wifi size={14} />}
              {simulateLowSignal
                ? "Simulated 1-Bar / Offline"
                : isBrowserOnline
                  ? "Signal Online"
                  : "Device Offline"}
            </span>

            <span className="pill db">
              <Database size={14} />
              {backend === "postgres-postgis"
                ? postgisReady
                  ? "PostgreSQL GiST Spatial"
                  : "PostgreSQL Ready"
                : "Local Spatial Fallback"}
            </span>

            <button
              type="button"
              className={`btn ${simulateLowSignal ? "btn-warning" : ""}`}
              onClick={() => setSimulateLowSignal((prev) => !prev)}
            >
              <Radio size={15} />
              {simulateLowSignal
                ? "Restore Signal (Test Sync)"
                : "Simulate 1-Bar / Offline"}
            </button>

            <button
              type="button"
              className="btn"
              disabled={syncing || queuedItems.length === 0 || effectiveOffline}
              onClick={() => handleSyncQueue(false)}
            >
              <RefreshCw size={15} />
              Queue ({queuedItems.length})
            </button>

            <button
              type="button"
              className={`btn ${victimProfile ? "btn-success" : ""}`}
              onClick={() => setActiveTab("profile")}
            >
              {victimProfile ? <UserCheck size={15} /> : <UserPlus size={15} />}
              {victimProfile ? victimProfile.fullName.split(" ")[0] : "Sign Up"}
            </button>
          </div>
        </div>
      </header>

      <nav className="nav-tabs" aria-label="Victim portal sections">
        <button
          type="button"
          className={`tab-btn ${activeTab === "sos" ? "active" : ""}`}
          onClick={() => setActiveTab("sos")}
        >
          <AlertTriangle size={17} />
          <span>Send SOS</span>
        </button>

        <button
          type="button"
          className={`tab-btn mobile-only-tab ${activeTab === "map" ? "active" : ""}`}
          onClick={() => setActiveTab("map")}
        >
          <MapPin size={17} />
          <span>Map &amp; Shelters</span>
        </button>

        <button
          type="button"
          className={`tab-btn ${activeTab === "guides" ? "active" : ""}`}
          onClick={() => setActiveTab("guides")}
        >
          <BookOpen size={17} />
          <span>Guides &amp; Helplines</span>
        </button>

        <button
          type="button"
          className={`tab-btn ${activeTab === "features" ? "active" : ""}`}
          onClick={() => setActiveTab("features")}
        >
          <Sparkles size={17} />
          <span>Features</span>
        </button>

        <button
          type="button"
          className={`tab-btn ${activeTab === "profile" ? "active" : ""}`}
          onClick={() => setActiveTab("profile")}
        >
          {victimProfile ? <UserCheck size={17} /> : <UserPlus size={17} />}
          <span>{victimProfile ? "Profile" : "Sign Up"}</span>
        </button>
      </nav>

      <main className="main-content">
        {bannerMessage && (
          <div
            className={`banner ${
              bannerMessage.tone === "success" ? "success" : ""
            }`}
          >
            <span>{bannerMessage.text}</span>
            <button
              type="button"
              className="btn"
              onClick={() => setBannerMessage(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {queuedItems.length > 0 && (
          <div className="banner">
            <div>
              <strong>
                {queuedItems.length} SOS alert
                {queuedItems.length > 1 ? "s" : ""} safely stored on your device
                (IndexedDB)
              </strong>{" "}
              — Geo Rescue will transmit automatically as soon as signal is
              restored.
            </div>
            <button
              type="button"
              className="btn btn-warning"
              disabled={effectiveOffline || syncing}
              onClick={() => handleSyncQueue(false)}
            >
              <RefreshCw size={14} />
              {effectiveOffline ? "Waiting for Signal..." : "Sync Now"}
            </button>
          </div>
        )}

        {(activeTab === "sos" || activeTab === "map") && (
          <div
            className="grid-main"
            data-mobile-tab={activeTab === "map" ? "map" : "sos"}
          >
            <section className="card victim-pane-sos">
              <div className="card-title">
                <span>Send Emergency SOS</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className={`type-chip ${sosMode === "quick" ? "selected" : ""}`}
                    style={{ padding: "5px 10px" }}
                    onClick={() => setSosMode("quick")}
                  >
                    Instant SOS
                  </button>
                  <button
                    type="button"
                    className={`type-chip ${sosMode === "detailed" ? "selected" : ""}`}
                    style={{ padding: "5px 10px" }}
                    onClick={() => setSosMode("detailed")}
                  >
                    Add Details
                  </button>
                </div>
              </div>

              {sosMode === "quick" ? (
                <div>
                  <p className="muted" style={{ marginTop: 0 }}>
                    No form needed — grabs your present GPS location
                    ({lat.toFixed(4)}, {lng.toFixed(4)}) and sends an urgent
                    critical alert immediately (or queues offline at 0–1 bar).
                  </p>

                  <div className="form-group">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                        marginBottom: 8,
                      }}
                    >
                      <span className="form-label" style={{ margin: 0 }}>
                        Present Location ({gpsStatus})
                      </span>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: "4px 10px", fontSize: "0.78rem" }}
                          onClick={handleDetectGps}
                        >
                          <MapPin size={13} />
                          Refresh GPS
                        </button>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: "4px 10px", fontSize: "0.78rem" }}
                          onClick={() => setActiveTab("map")}
                        >
                          <Search size={13} />
                          Search / Pin on Map
                        </button>
                      </div>
                    </div>
                    {(locationSource === "default" ||
                      (gpsAccuracyMeters !== null && gpsAccuracyMeters > 500)) && (
                      <div
                        style={{
                          padding: "8px 10px",
                          borderRadius: 10,
                          border: "1px solid #f59e0b",
                          background: "#fffbeb",
                          color: "#92400e",
                          fontSize: "0.8rem",
                          marginBottom: 8,
                        }}
                      >
                        {locationSource === "default"
                          ? "GPS is not locked yet — tap Refresh GPS (allow location access) or Search / Pin on Map to set your exact village/area."
                          : `Browser returned a coarse network/IP location (±${gpsAccuracyMeters}m), which may show the nearest city hub instead of your village. Step outdoors for GPS or tap Search / Pin on Map.`}
                      </div>
                    )}
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="contact-phone-quick">
                      Phone Number (Optional — lets responders call you)
                    </label>
                    <input
                      id="contact-phone-quick"
                      type="tel"
                      className="input"
                      placeholder="+91-98..."
                      value={contactPhone}
                      onChange={(e) => setContactPhone(e.target.value)}
                    />
                  </div>

                  {renderPhotoField(
                    "sos-image-quick",
                    "Optional Photo (Auto-compressed for low signal)"
                  )}

                  {renderVoiceField(
                    "sos-voice-quick",
                    "Optional Voice Message (Up to 45s, works offline)"
                  )}

                  <button
                    type="button"
                    disabled={submitting || isRecordingVoice}
                    onClick={handleInstantSos}
                    className="btn btn-danger sos-submit"
                    style={{ padding: "16px", fontSize: "1.02rem" }}
                  >
                    <Send size={18} />
                    {isRecordingVoice
                      ? "Stop Recording to Send SOS"
                      : submitting
                        ? "Sending Location..."
                        : effectiveOffline
                          ? "Queue Instant SOS Offline"
                          : "Send Present Location SOS Now"}
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmitSos}>
                <div className="form-group">
                  <label className="form-label">Emergency Type</label>
                  <div className="type-grid">
                    {EMERGENCY_TYPES.map((t) => (
                      <button
                        key={t.value}
                        type="button"
                        className={`type-chip ${
                          emergencyType === t.value ? "selected" : ""
                        }`}
                        onClick={() => setEmergencyType(t.value)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="row-2">
                  <div className="form-group">
                    <label className="form-label" htmlFor="reporter-name">
                      Your Name / ID *
                    </label>
                    <input
                      id="reporter-name"
                      className="input"
                      placeholder="e.g., Arjun K."
                      value={reporterName}
                      onChange={(e) => setReporterName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="contact-phone">
                      Phone (optional)
                    </label>
                    <input
                      id="contact-phone"
                      type="tel"
                      className="input"
                      placeholder="+91-98..."
                      value={contactPhone}
                      onChange={(e) => setContactPhone(e.target.value)}
                    />
                  </div>
                </div>

                <div className="row-2">
                  <div className="form-group">
                    <label className="form-label" htmlFor="severity">
                      Severity
                    </label>
                    <select
                      id="severity"
                      className="select"
                      value={severity}
                      onChange={(e) => setSeverity(e.target.value as Severity)}
                    >
                      <option value="critical">Critical (Life-Threatening)</option>
                      <option value="high">High (Urgent Rescue)</option>
                      <option value="medium">Medium (Need Shelter / Aid)</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="people-count">
                      People Needing Help
                    </label>
                    <input
                      id="people-count"
                      type="number"
                      min={1}
                      max={500}
                      className="input"
                      value={peopleCount}
                      onChange={(e) =>
                        setPeopleCount(Math.max(1, Number(e.target.value) || 1))
                      }
                    />
                  </div>
                </div>

                <div className="form-group">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 6,
                    }}
                  >
                    <span className="form-label" style={{ margin: 0 }}>
                      GPS Location ({gpsStatus})
                    </span>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: "4px 10px", fontSize: "0.78rem" }}
                        onClick={handleDetectGps}
                      >
                        <MapPin size={13} />
                        Use My GPS
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: "4px 10px", fontSize: "0.78rem" }}
                        onClick={() => setActiveTab("map")}
                      >
                        <Search size={13} />
                        Search / Pin
                      </button>
                    </div>
                  </div>
                  <div className="row-2">
                    <input
                      aria-label="Latitude"
                      className="input"
                      type="number"
                      step="0.000001"
                      value={lat}
                      onChange={(e) => {
                        locationSourceRef.current = "manual";
                        setLocationSource("manual");
                        setGpsAccuracyMeters(null);
                        setGpsStatus("Manual coordinates entered");
                        setLat(Number(e.target.value));
                      }}
                    />
                    <input
                      aria-label="Longitude"
                      className="input"
                      type="number"
                      step="0.000001"
                      value={lng}
                      onChange={(e) => {
                        locationSourceRef.current = "manual";
                        setLocationSource("manual");
                        setGpsAccuracyMeters(null);
                        setGpsStatus("Manual coordinates entered");
                        setLng(Number(e.target.value));
                      }}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="notes">
                    Situation / Landmark Notes
                  </label>
                  <textarea
                    id="notes"
                    rows={3}
                    className="textarea"
                    placeholder="e.g., 2nd floor trapped by floodwater, roof access clear"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>

                {renderPhotoField(
                  "sos-image",
                  "Attach Scene / Injury Photo (Optional — auto-compressed for 1-bar)"
                )}

                {renderVoiceField(
                  "sos-voice",
                  "Attach Victim Voice Message (Optional — up to 45s, saved offline)"
                )}

                <button
                  type="submit"
                  disabled={submitting || isRecordingVoice}
                  className="btn btn-danger sos-submit"
                >
                  <Send size={17} />
                  {isRecordingVoice
                    ? "Stop Recording to Send SOS"
                    : submitting
                      ? "Sending / Queuing..."
                      : effectiveOffline
                        ? "Save SOS Offline (Auto-Sends on Signal)"
                        : "Send Emergency SOS Now"}
                </button>
              </form>
              )}

              {(queuedItems.length > 0 || mySentIncidents.length > 0) && (
                <div style={{ marginTop: 16 }}>
                  <h3 style={{ fontSize: "0.9rem", margin: "0 0 8px" }}>
                    Your SOS Status
                  </h3>
                  <div className="incident-table">
                    {queuedItems.map((q) => (
                      <div key={q.clientId} className="resource-card">
                        <span className="tag high">QUEUED OFFLINE</span>{" "}
                        <strong style={{ marginLeft: 6 }}>
                          {q.payload.emergencyType.toUpperCase()}
                        </strong>
                        <div className="muted" style={{ marginTop: 4 }}>
                          Waiting for signal · Saved at{" "}
                          {new Date(q.queuedAt).toLocaleTimeString()}
                        </div>
                        {q.payload.imageData && (
                          <img
                            src={q.payload.imageData}
                            alt="Queued SOS attachment"
                            style={{
                              marginTop: 8,
                              width: "100%",
                              maxHeight: 120,
                              objectFit: "cover",
                              borderRadius: 8,
                              border: "1px solid var(--border)",
                            }}
                          />
                        )}
                        {q.payload.voiceData && (
                          <div style={{ marginTop: 8 }}>
                            <div className="muted" style={{ marginBottom: 4 }}>
                              Voice Message
                              {q.payload.voiceDurationSec
                                ? ` (${formatAudioDuration(q.payload.voiceDurationSec)})`
                                : ""}
                            </div>
                            <audio
                              controls
                              src={q.payload.voiceData}
                              style={{ width: "100%", height: 36 }}
                            />
                          </div>
                        )}
                      </div>
                    ))}
                    {mySentIncidents.map((inc) => (
                      <div key={inc.id} className="resource-card">
                        <span className="tag rescued">SENT TO RESPONDERS</span>{" "}
                        <strong style={{ marginLeft: 6 }}>
                          {inc.emergencyType.toUpperCase()} (#{inc.id})
                        </strong>
                        <div className="muted" style={{ marginTop: 4 }}>
                          Received at {new Date(inc.syncedAt).toLocaleTimeString()}
                        </div>
                        {inc.imageData && (
                          <img
                            src={inc.imageData}
                            alt="Sent SOS attachment"
                            style={{
                              marginTop: 8,
                              width: "100%",
                              maxHeight: 120,
                              objectFit: "cover",
                              borderRadius: 8,
                              border: "1px solid var(--border)",
                            }}
                          />
                        )}
                        {inc.voiceData && (
                          <div style={{ marginTop: 8 }}>
                            <div className="muted" style={{ marginBottom: 4 }}>
                              Voice Message
                              {inc.voiceDurationSec
                                ? ` (${formatAudioDuration(inc.voiceDurationSec)})`
                                : ""}
                            </div>
                            <audio
                              controls
                              src={inc.voiceData}
                              style={{ width: "100%", height: 36 }}
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            <section className="card victim-pane-map">
              <div className="card-title">
                <span>Nearest Shelters, Hospitals &amp; Safe Zones</span>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <select
                    aria-label="Filter facility type"
                    className="select"
                    style={{
                      width: "auto",
                      padding: "5px 10px",
                      fontSize: "0.82rem",
                    }}
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                  >
                    <option value="all">All Facilities</option>
                    <option value="shelter">Shelters</option>
                    <option value="hospital">Hospitals</option>
                    <option value="fire_station">Fire Stations</option>
                    <option value="rescue_hub">Rescue Hubs</option>
                  </select>

                  <select
                    aria-label="Search radius"
                    className="select"
                    style={{
                      width: "auto",
                      padding: "5px 10px",
                      fontSize: "0.82rem",
                    }}
                    value={radiusKm}
                    onChange={(e) => setRadiusKm(Number(e.target.value))}
                  >
                    <option value={5}>Within 5 km</option>
                    <option value={15}>Within 15 km</option>
                    <option value={50}>Within 50 km</option>
                    <option value={20000}>All Registered Stations</option>
                  </select>
                </div>
              </div>

              <p className="muted" style={{ marginTop: 0, marginBottom: 10 }}>
                Search your village/area (e.g., Magalpalle) or tap anywhere on
                the map to set your exact SOS pin.
              </p>

              <form
                onSubmit={handleSearchArea}
                style={{
                  display: "flex",
                  gap: 8,
                  marginBottom: 10,
                  flexWrap: "wrap",
                }}
              >
                <input
                  aria-label="Search village, area, or landmark"
                  className="input"
                  style={{ flex: "1 1 200px" }}
                  placeholder="Search area/village (e.g., Magalpalle, Ibrahimpatnam)"
                  value={areaQuery}
                  onChange={(e) => setAreaQuery(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn"
                  disabled={searchingArea || areaQuery.trim().length < 2}
                >
                  <Search size={15} />
                  {searchingArea ? "Searching..." : "Find Place"}
                </button>
              </form>

              {areaResults.length > 0 && (
                <div
                  className="incident-table"
                  style={{ marginBottom: 10, gap: 6 }}
                >
                  {areaResults.map((place, idx) => (
                    <button
                      key={`${place.lat}-${place.lng}-${idx}`}
                      type="button"
                      className="resource-card clickable"
                      style={{ textAlign: "left", padding: "9px 12px" }}
                      onClick={() => {
                        gpsRequestIdRef.current++;
                        locationSourceRef.current = "search";
                        setLocationSource("search");
                        setGpsAccuracyMeters(null);
                        setLat(Number(place.lat.toFixed(6)));
                        setLng(Number(place.lng.toFixed(6)));
                        setGpsStatus(
                          `Pinned: ${place.label.split(",")[0]}`
                        );
                        setAreaResults([]);
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>
                        <MapPin
                          size={13}
                          style={{ verticalAlign: "middle", marginRight: 5 }}
                        />
                        {place.label}
                      </div>
                      <div className="muted" style={{ fontSize: "0.75rem" }}>
                        {place.lat.toFixed(5)}, {place.lng.toFixed(5)} — Tap to
                        set SOS pin here
                      </div>
                    </button>
                  ))}
                </div>
              )}

              <RescueMap
                centerLat={lat}
                centerLng={lng}
                radiusKm={radiusKm}
                resources={resources}
                incidents={mySentIncidents}
                queuedItems={queuedItems}
                highlightedTarget={highlightedTarget}
                locationLabel={
                  locationSource === "manual"
                    ? "Your Manual Map Pin"
                    : locationSource === "search"
                      ? gpsStatus
                      : gpsAccuracyMeters !== null
                        ? `Your GPS (±${gpsAccuracyMeters}m)`
                        : "Default Area Pin (Tap GPS or Map)"
                }
                onPickLocation={(pickedLat, pickedLng) => {
                  gpsRequestIdRef.current++;
                  locationSourceRef.current = "manual";
                  setLocationSource("manual");
                  setGpsAccuracyMeters(null);
                  setLat(pickedLat);
                  setLng(pickedLng);
                  setGpsStatus("Manual map pin set");
                }}
              />

              <div className="resource-list">
                {resources.map((res) => {
                  const isSelected =
                    highlightedTarget?.kind === "resource" &&
                    highlightedTarget.id === res.id;
                  return (
                    <div
                      key={res.id}
                      role="button"
                      tabIndex={0}
                      className={`resource-card clickable ${
                        isSelected ? "selected" : ""
                      }`}
                      onClick={() =>
                        setHighlightedTarget({
                          kind: "resource",
                          id: res.id,
                          nonce: Date.now(),
                        })
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setHighlightedTarget({
                            kind: "resource",
                            id: res.id,
                            nonce: Date.now(),
                          });
                        }
                      }}
                    >
                      <div className="resource-header">
                        <span className={`tag ${res.category}`}>
                          {res.category.replace("_", " ")}
                        </span>
                        <strong>{res.distanceKm ?? "?"} km</strong>
                      </div>
                      <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>
                        {res.name}
                      </div>
                      <div className="muted" style={{ margin: "4px 0" }}>
                        {res.address}
                      </div>
                      <div
                        className="muted"
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          marginTop: 6,
                        }}
                      >
                        <span>
                          Spots: {res.availableSpots}/{res.capacity}
                        </span>
                        <span style={{ color: isSelected ? "#0369a1" : undefined }}>
                          {isSelected ? "Highlighted on Map" : `Tel: ${res.phone || "112"}`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {activeTab === "guides" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <section className="card">
              <h2 className="card-title">
                <span>
                  <PhoneCall
                    size={17}
                    style={{ verticalAlign: "middle", marginRight: 6 }}
                  />
                  Emergency Helpline Numbers (Available Offline)
                </span>
              </h2>
              <div className="resource-list">
                {EMERGENCY_HELPLINES.map((h) => (
                  <div key={h.number} className="resource-card">
                    <div style={{ fontWeight: 700 }}>{h.label}</div>
                    <div
                      style={{
                        fontSize: "1.4rem",
                        fontWeight: 800,
                        color: "#dc2626",
                        margin: "4px 0",
                      }}
                    >
                      {h.number}
                    </div>
                    <div className="muted">{h.note}</div>
                  </div>
                ))}
              </div>
            </section>

            <section className="guides-grid">
              {OFFLINE_EMERGENCY_GUIDES.map((guide) => (
                <article key={guide.id} className="card">
                  <span className="tag shelter">{guide.category}</span>
                  <h3 style={{ margin: "8px 0 4px", fontSize: "1rem" }}>
                    {guide.title}
                  </h3>
                  <ol>
                    {guide.steps.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ol>
                </article>
              ))}
            </section>
          </div>
        )}

        {activeTab === "features" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <section className="card">
              <div className="card-title">
                <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <img
                    src="/geo-rescue-logo.jpg"
                    alt="Geo Rescue — Search & Rescue"
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: 12,
                      background: "#ffffff",
                      padding: 2,
                      objectFit: "contain",
                      flexShrink: 0,
                    }}
                  />
                  <span>
                    <Sparkles
                      size={17}
                      style={{ verticalAlign: "middle", marginRight: 6 }}
                    />
                    Geo Rescue App Features
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => setActiveTab("sos")}
                >
                  <Send size={15} />
                  Open Send SOS
                </button>
              </div>
              <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
                Built for disasters and weak-signal zones — send SOS alerts with
                GPS, voice notes, compressed photos, and callback numbers even
                when mobile coverage drops to 0–1 bar.
              </p>

              <div className="resource-list" style={{ marginTop: 0 }}>
                {APP_FEATURES.map((feat) => {
                  const Icon = feat.icon;
                  return (
                    <article key={feat.id} className="resource-card">
                      <div className="resource-header">
                        <span
                          className={`tag ${feat.tagClass}`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                          }}
                        >
                          <Icon size={12} />
                          {feat.badge}
                        </span>
                      </div>
                      <h3
                        style={{
                          margin: "4px 0 6px",
                          fontSize: "0.96rem",
                          fontWeight: 700,
                        }}
                      >
                        {feat.title}
                      </h3>
                      <p
                        className="muted"
                        style={{ margin: 0, lineHeight: 1.5 }}
                      >
                        {feat.description}
                      </p>
                    </article>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {activeTab === "profile" && (
          <VictimProfilePanel
            victimProfile={victimProfile}
            attachProfileToSos={attachProfileToSos}
            isOffline={effectiveOffline}
            onToggleAttach={setAttachProfileToSos}
            onAuthSuccess={(profile) => applyVictimProfile(profile)}
            onProfileUpdated={(profile) => applyVictimProfile(profile)}
            onLogout={() => applyVictimProfile(null)}
            onOpenSos={() => setActiveTab("sos")}
          />
        )}
      </main>
    </div>
  );
}
