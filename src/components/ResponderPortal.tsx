"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellRing,
  CheckCircle2,
  Compass,
  Database,
  ExternalLink,
  LogOut,
  MapPin,
  Mic,
  Navigation,
  PhoneCall,
  Radio,
  RefreshCw,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import RescueMap, { MapHighlightTarget } from "./RescueMap";
import {
  NavigationRoute,
  fetchNavigationRoute,
  formatStepDistance,
} from "@/lib/navigation";
import {
  ROLE_LABEL,
  describePrimaryTarget,
  isAlertRelevantToRole,
  playAlertTone,
} from "@/lib/notifications";
import { formatAudioDuration, isSafeAudioDataUrl } from "@/lib/media";
import { getCallablePhoneHref } from "@/lib/phone";
import { acquireAccuratePosition } from "@/lib/geolocation";
import {
  IncidentStatus,
  RescueResource,
  ResponderProfile,
  Severity,
  SosIncident,
  StorageBackend,
} from "@/lib/types";

type ResponderTab = "dispatch" | "pending" | "dispatched" | "rescued" | "database";

interface ResponderPortalProps {
  responder: ResponderProfile;
  onLogout: () => void;
}

export default function ResponderPortal({
  responder,
  onLogout,
}: ResponderPortalProps) {
  const [activeTab, setActiveTab] = useState<ResponderTab>("dispatch");
  const [backend, setBackend] = useState<StorageBackend>(
    "local-spatial-fallback"
  );
  const [postgisReady, setPostgisReady] = useState(false);

  const [centerLat, setCenterLat] = useState(responder.lat || 12.9716);
  const [centerLng, setCenterLng] = useState(responder.lng || 77.5946);
  const [radiusKm] = useState(25);
  const [gpsPermission, setGpsPermission] = useState<
    "prompt" | "granted" | "denied" | "unsupported"
  >("prompt");
  const [gpsStatus, setGpsStatus] = useState("Map location permission needed");

  const [resources, setResources] = useState<RescueResource[]>([]);
  const [units, setUnits] = useState<ResponderProfile[]>([]);
  const [incidents, setIncidents] = useState<SosIncident[]>([]);
  const [statusFilter, setStatusFilter] = useState<"active" | "pending" | "dispatched">("active");
  const [severityFilter, setSeverityFilter] = useState<"all" | Severity>("all");
  const [unitName, setUnitName] = useState(responder.unitName);
  const [responderLiveCoords, setResponderLiveCoords] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  const [activeRoute, setActiveRoute] = useState<NavigationRoute | null>(null);
  const [routeLoadingId, setRouteLoadingId] = useState<string | null>(null);
  const [highlightedTarget, setHighlightedTarget] =
    useState<MapHighlightTarget | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [onlyMyRoleAlerts, setOnlyMyRoleAlerts] = useState(false);
  const [desktopPerm, setDesktopPerm] = useState<
    "default" | "granted" | "denied" | "unsupported"
  >("default");
  const [latestRoleAlert, setLatestRoleAlert] = useState<SosIncident | null>(
    null
  );
  const seenIncidentIdsRef = useRef<Set<string> | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string>("");

  const loadData = useCallback(
    async (isManual = false) => {
      if (isManual) setLoading(true);
      try {
        const refLat = responderLiveCoords?.lat ?? responder.lat ?? 12.9716;
        const refLng = responderLiveCoords?.lng ?? responder.lng ?? 77.5946;
        const [healthRes, incRes, resRes, unitsRes] = await Promise.all([
          fetch("/api/health"),
          fetch(`/api/sos?lat=${refLat}&lng=${refLng}&radiusKm=500`),
          fetch(
            `/api/resources/nearby?lat=${refLat}&lng=${refLng}&radiusKm=20000`
          ),
          fetch(`/api/responders?lat=${refLat}&lng=${refLng}`),
        ]);

        if (incRes.status === 401 || unitsRes.status === 401) {
          onLogout();
          return;
        }

        if (healthRes.ok) {
          const h = (await healthRes.json()) as {
            backend: StorageBackend;
            postgisReady: boolean;
          };
          setBackend(h.backend);
          setPostgisReady(h.postgisReady);
        }

        if (incRes.ok) {
          const incData = (await incRes.json()) as {
            incidents: SosIncident[];
            backend: StorageBackend;
          };
          const incoming = incData.incidents;
          if (seenIncidentIdsRef.current === null) {
            seenIncidentIdsRef.current = new Set(incoming.map((i) => i.id));
          } else {
            const newlyArrived = incoming.filter(
              (i) =>
                i.status === "pending" && !seenIncidentIdsRef.current!.has(i.id)
            );
            for (const item of incoming) {
              seenIncidentIdsRef.current.add(item.id);
            }
            const targeted = newlyArrived.filter((i) =>
              isAlertRelevantToRole(i.emergencyType, responder.role)
            );
            if (targeted.length > 0) {
              const newestTarget = targeted[0];
              setLatestRoleAlert(newestTarget);
              if (soundEnabled) {
                playAlertTone();
              }
              if (
                typeof window !== "undefined" &&
                "Notification" in window &&
                Notification.permission === "granted"
              ) {
                const n = new Notification(
                  `${newestTarget.emergencyType.toUpperCase()} SOS — ${ROLE_LABEL[responder.role]}`,
                  {
                    body: `${newestTarget.reporterName} (${newestTarget.peopleCount} ppl) at ${newestTarget.lat.toFixed(4)}, ${newestTarget.lng.toFixed(4)}`,
                  }
                );
                n.onclick = () => {
                  window.focus();
                };
              }
            }
          }
          setIncidents(incoming);
          setBackend(incData.backend);
        }

        if (resRes.ok) {
          const resData = (await resRes.json()) as {
            resources: RescueResource[];
          };
          setResources(resData.resources);
        }

        if (unitsRes.ok) {
          const unitsData = (await unitsRes.json()) as {
            responders: ResponderProfile[];
          };
          setUnits(unitsData.responders);
        }

        setLastUpdated(new Date().toLocaleTimeString());
      } finally {
        if (isManual) setLoading(false);
      }
    },
    [responderLiveCoords, responder.lat, responder.lng, responder.role, soundEnabled, onLogout]
  );

  const requestResponderGps = useCallback(async () => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGpsPermission("unsupported");
      setGpsStatus("Geolocation unsupported — click map to set station pin");
      return;
    }
    setGpsStatus("Acquiring high-accuracy GPS...");
    try {
      const fix = await acquireAccuratePosition({
        maxWaitMs: 10_000,
        desiredAccuracyMeters: 50,
        refineWindowMs: 3_500,
        onProgress: (partial) => {
          setCenterLat(partial.lat);
          setCenterLng(partial.lng);
          setResponderLiveCoords({ lat: partial.lat, lng: partial.lng });
          setGpsStatus(`Refining Map GPS (±${partial.accuracyMeters}m)...`);
        },
      });
      setGpsPermission("granted");
      setCenterLat(fix.lat);
      setCenterLng(fix.lng);
      setResponderLiveCoords({ lat: fix.lat, lng: fix.lng });
      setGpsStatus(
        fix.isCoarse
          ? `Coarse network fix (±${fix.accuracyMeters}m) — click map to adjust`
          : `Map GPS active (±${fix.accuracyMeters}m)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "GPS unavailable";
      if (/denied/i.test(msg)) {
        setGpsPermission("denied");
        setGpsStatus("Location permission denied — allow in browser or click map");
      } else {
        setGpsStatus(`GPS unavailable (${msg}) — click map to set pin`);
      }
    }
  }, []);

  useEffect(() => {
    if (
      typeof navigator !== "undefined" &&
      "permissions" in navigator &&
      typeof navigator.permissions.query === "function"
    ) {
      navigator.permissions
        .query({ name: "geolocation" })
        .then((status) => {
          if (status.state === "granted") {
            setGpsPermission("granted");
            requestResponderGps();
          } else if (status.state === "denied") {
            setGpsPermission("denied");
            setGpsStatus("Location permission denied — allow in browser or click map");
          }
        })
        .catch(() => {});
    }
  }, [requestResponderGps]);

  useEffect(() => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setDesktopPerm("unsupported");
      return;
    }
    setDesktopPerm(Notification.permission);
  }, []);

  async function handleEnableDesktopAlerts() {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setDesktopPerm("unsupported");
      return;
    }
    const perm = await Notification.requestPermission();
    setDesktopPerm(perm);
    if (perm === "granted") {
      new Notification("Geo Rescue Alerts Active", {
        body: `Listening for ${ROLE_LABEL[responder.role]} emergencies.`,
      });
    }
  }

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = setInterval(() => {
      loadData();
    }, 5000);
    return () => clearInterval(id);
  }, [autoRefresh, loadData]);

  async function handleSaveMyUnitLocation() {
    const res = await fetch("/api/responder/location", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat: centerLat, lng: centerLng }),
    });
    if (res.status === 401) {
      onLogout();
      return;
    }
    if (res.ok) {
      await loadData();
    }
  }

  async function handleNavigateToIncident(
    inc: SosIncident,
    overrideUnit?: ResponderProfile
  ) {
    setRouteLoadingId(inc.id);
    try {
      const selectedUnit =
        overrideUnit ?? units.find((u) => u.unitName === unitName);
      const useLive = !overrideUnit && responderLiveCoords !== null;
      const originLat = useLive
        ? responderLiveCoords.lat
        : selectedUnit?.lat ?? responder.lat;
      const originLng = useLive
        ? responderLiveCoords.lng
        : selectedUnit?.lng ?? responder.lng;
      const originLabel = useLive
        ? `${responder.unitName} (Live GPS)`
        : selectedUnit
          ? `${selectedUnit.unitName} (${selectedUnit.badgeCode})`
          : `${responder.unitName} Base`;

      const route = await fetchNavigationRoute({
        incidentId: inc.id,
        fromLat: originLat,
        fromLng: originLng,
        fromLabel: originLabel,
        toLat: inc.lat,
        toLng: inc.lng,
        toLabel: `${inc.emergencyType.toUpperCase()} — ${inc.reporterName}`,
      });
      setActiveRoute(route);
    } finally {
      setRouteLoadingId(null);
    }
  }

  async function handleUpdateStatus(id: string, status: IncidentStatus) {
    setActionError(null);
    const res = await fetch(`/api/sos/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        status,
        assignedUnit:
          status === "dispatched" ? unitName.trim() || "Rapid Unit Alpha-1" : undefined,
      }),
    });
    if (res.status === 401) {
      onLogout();
      return;
    }
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setActionError(err.error ?? "Could not update incident status.");
      return;
    }
    if (status === "rescued" && activeRoute?.incidentId === id) {
      setActiveRoute(null);
    }
    await loadData();
  }

  async function handleDeleteRescued(id: string) {
    setActionError(null);
    setDeletingId(id);
    try {
      const res = await fetch(`/api/sos/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.status === 401) {
        onLogout();
        return;
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(err.error ?? "Could not delete rescued incident.");
        return;
      }
      setConfirmDeleteId(null);
      await loadData();
    } finally {
      setDeletingId(null);
    }
  }

  const stats = useMemo(() => {
    const pending = incidents.filter((i) => i.status === "pending").length;
    const dispatched = incidents.filter((i) => i.status === "dispatched").length;
    const rescued = incidents.filter((i) => i.status === "rescued").length;
    const criticalActive = incidents.filter(
      (i) => i.status !== "rescued" && i.severity === "critical"
    ).length;
    const targetedPending = incidents.filter(
      (i) =>
        i.status === "pending" &&
        isAlertRelevantToRole(i.emergencyType, responder.role)
    ).length;
    return { pending, dispatched, rescued, criticalActive, targetedPending };
  }, [incidents, responder.role]);

  const activeIncidents = useMemo(() => {
    return incidents.filter((inc) => {
      if (inc.status === "rescued") return false;
      if (statusFilter !== "active" && inc.status !== statusFilter) return false;
      if (severityFilter !== "all" && inc.severity !== severityFilter) return false;
      if (
        onlyMyRoleAlerts &&
        !isAlertRelevantToRole(inc.emergencyType, responder.role)
      ) {
        return false;
      }
      return true;
    });
  }, [incidents, statusFilter, severityFilter, onlyMyRoleAlerts, responder.role]);

  const pendingIncidents = useMemo(
    () =>
      incidents.filter(
        (inc) =>
          inc.status === "pending" &&
          (!onlyMyRoleAlerts ||
            isAlertRelevantToRole(inc.emergencyType, responder.role))
      ),
    [incidents, onlyMyRoleAlerts, responder.role]
  );

  const dispatchedIncidents = useMemo(
    () =>
      incidents.filter(
        (inc) =>
          inc.status === "dispatched" &&
          (!onlyMyRoleAlerts ||
            isAlertRelevantToRole(inc.emergencyType, responder.role))
      ),
    [incidents, onlyMyRoleAlerts, responder.role]
  );

  const rescuedIncidents = useMemo(
    () => incidents.filter((inc) => inc.status === "rescued"),
    [incidents]
  );

  function renderIncidentCard(inc: SosIncident, allowNavigate = true) {
    const canRescue = isAlertRelevantToRole(inc.emergencyType, responder.role);
    const telHref = getCallablePhoneHref(inc.contactPhone);
    const iceTelHref = getCallablePhoneHref(inc.emergencyContactPhone);
    const hasPersonalDetails = Boolean(
      inc.victimHeight ||
        inc.victimWeight ||
        inc.bloodGroup ||
        inc.medicalNotes ||
        inc.emergencyContactName ||
        inc.emergencyContactPhone
    );
    return (
      <div key={inc.id} className="resource-card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <span className={`tag ${inc.severity}`}>{inc.severity}</span>
            <span className={`tag ${inc.status}`}>{inc.status}</span>
            {inc.queuedOffline && (
              <span className="tag medium">Offline-Synced</span>
            )}
            {isSafeAudioDataUrl(inc.voiceData) && (
              <span
                className="tag"
                style={{
                  background: "#e0f2fe",
                  color: "#0369a1",
                  border: "1px solid #7dd3fc",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Mic size={11} />
                Voice Note
              </span>
            )}
            <span
              className={`tag ${
                isAlertRelevantToRole(inc.emergencyType, responder.role)
                  ? "fire_station"
                  : "shelter"
              }`}
            >
              {isAlertRelevantToRole(inc.emergencyType, responder.role)
                ? `Alert: ${ROLE_LABEL[responder.role]}`
                : `Target: ${describePrimaryTarget(inc.emergencyType)}`}
            </span>
          </div>
          {allowNavigate && inc.status !== "rescued" && (
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="btn"
                disabled={!canRescue}
                title={
                  canRescue
                    ? "Navigate to this incident"
                    : `Only ${describePrimaryTarget(inc.emergencyType)} / Command HQ can handle ${inc.emergencyType}`
                }
                style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                onClick={() => {
                  setActiveTab("dispatch");
                  handleNavigateToIncident(inc);
                }}
              >
                <Navigation size={12} />
                {routeLoadingId === inc.id ? "Routing..." : "Navigate"}
              </button>
            </div>
          )}
        </div>

        <div style={{ fontWeight: 700, marginTop: 8 }}>
          {inc.emergencyType.toUpperCase()} — {inc.reporterName} (
          {inc.peopleCount} ppl)
        </div>
        <div className="muted" style={{ marginTop: 4 }}>
          GPS: {inc.lat.toFixed(5)}, {inc.lng.toFixed(5)} · Tel:{" "}
          {telHref ? (
            <a
              href={telHref}
              style={{ color: "#047857", fontWeight: 600, textDecoration: "underline" }}
            >
              {inc.contactPhone.trim()}
            </a>
          ) : (
            inc.contactPhone || "N/A"
          )}
        </div>
        {inc.assignedUnit && (
          <div className="muted" style={{ marginTop: 2 }}>
            Unit: <strong>{inc.assignedUnit}</strong>
          </div>
        )}
        <div className="muted" style={{ marginTop: 2 }}>
          Reported: {new Date(inc.syncedAt).toLocaleString()}
        </div>
        {inc.notes && (
          <div style={{ marginTop: 6, fontSize: "0.85rem" }}>{inc.notes}</div>
        )}
        {hasPersonalDetails && (
          <div
            style={{
              marginTop: 8,
              padding: "8px 10px",
              borderRadius: 10,
              border: "1px solid #6ee7b7",
              background: "#ecfdf5",
              fontSize: "0.82rem",
            }}
          >
            <div style={{ fontWeight: 700, color: "#047857", marginBottom: 4 }}>
              Victim Personal &amp; Emergency Profile
            </div>
            <div className="muted" style={{ color: "#1e293b" }}>
              {[
                inc.victimHeight ? `Height: ${inc.victimHeight}` : null,
                inc.victimWeight ? `Weight: ${inc.victimWeight}` : null,
                inc.bloodGroup ? `Blood: ${inc.bloodGroup}` : null,
              ]
                .filter(Boolean)
                .join(" · ") || "Physical details not listed"}
            </div>
            {(inc.emergencyContactName || inc.emergencyContactPhone) && (
              <div className="muted" style={{ marginTop: 3, color: "#92400e" }}>
                Emergency Contact:{" "}
                <strong>
                  {inc.emergencyContactName || "ICE"}
                  {inc.emergencyContactPhone
                    ? ` (${inc.emergencyContactPhone})`
                    : ""}
                </strong>
              </div>
            )}
            {inc.medicalNotes && (
              <div className="muted" style={{ marginTop: 3, color: "#b91c1c" }}>
                Medical: {inc.medicalNotes}
              </div>
            )}
          </div>
        )}
        {inc.imageData && (
          <div style={{ marginTop: 8 }}>
            <a
              href={inc.imageData}
              target="_blank"
              rel="noreferrer"
              title="Open full image in new tab"
            >
              <img
                src={inc.imageData}
                alt={`SOS photo from ${inc.reporterName}`}
                style={{
                  width: "100%",
                  maxHeight: 180,
                  objectFit: "cover",
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                }}
              />
            </a>
          </div>
        )}
        {isSafeAudioDataUrl(inc.voiceData) && (
          <div
            style={{
              marginTop: 8,
              padding: "8px 10px",
              borderRadius: 10,
              border: "1px solid #7dd3fc",
              background: "#f0f9ff",
            }}
          >
            <div
              className="muted"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                marginBottom: 6,
                color: "#0369a1",
                fontWeight: 600,
              }}
            >
              <Mic size={13} />
              Victim Voice Message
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

        <div
          className="incident-actions"
          style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}
        >
          {telHref &&
            (canRescue ? (
              <a
                href={telHref}
                className="btn btn-success"
                style={{ textDecoration: "none" }}
              >
                <PhoneCall size={15} />
                Call {inc.contactPhone.trim()}
              </a>
            ) : (
              <button type="button" className="btn" disabled>
                <PhoneCall size={15} />
                Call {inc.contactPhone.trim()}
              </button>
            ))}
          {iceTelHref &&
            (canRescue ? (
              <a
                href={iceTelHref}
                className="btn btn-warning"
                style={{ textDecoration: "none" }}
              >
                <PhoneCall size={15} />
                Call ICE ({inc.emergencyContactPhone?.trim()})
              </a>
            ) : (
              <button type="button" className="btn" disabled>
                <PhoneCall size={15} />
                Call ICE ({inc.emergencyContactPhone?.trim()})
              </button>
            ))}
          {inc.status === "pending" && (
            <button
              type="button"
              className="btn btn-warning"
              disabled={!canRescue}
              onClick={() => handleUpdateStatus(inc.id, "dispatched")}
            >
              Dispatch {unitName || "Unit"}
            </button>
          )}
          {inc.status !== "rescued" && (
            <button
              type="button"
              className="btn btn-success"
              disabled={!canRescue}
              onClick={() => handleUpdateStatus(inc.id, "rescued")}
            >
              <CheckCircle2 size={15} />
              Mark Rescued
            </button>
          )}
          {inc.status === "rescued" && (
            confirmDeleteId === inc.id ? (
              <>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={!canRescue || deletingId === inc.id}
                  onClick={() => handleDeleteRescued(inc.id)}
                >
                  <Trash2 size={15} />
                  {deletingId === inc.id ? "Deleting..." : "Confirm Delete"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={deletingId === inc.id}
                  onClick={() => setConfirmDeleteId(null)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn"
                disabled={!canRescue}
                style={{
                  borderColor: "#fca5a5",
                  color: "#dc2626",
                }}
                onClick={() => setConfirmDeleteId(inc.id)}
              >
                <Trash2 size={15} />
                Delete Record
              </button>
            )
          )}
        </div>
        {!canRescue && (
          <div className="muted" style={{ marginTop: 8, fontSize: "0.78rem" }}>
            Handled by <strong>{describePrimaryTarget(inc.emergencyType)}</strong>{" "}
            — rescue options disabled for {ROLE_LABEL[responder.role]}.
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
              <h1>Geo Rescue — Responder Control Room</h1>
              <p>
                Signed in as <strong>{responder.fullName}</strong> (
                {responder.badgeCode} · {responder.unitName})
              </p>
            </div>
          </div>

          <div className="status-controls">
            <span className="pill db">
              <Database size={14} />
              {backend === "postgres-postgis"
                ? postgisReady
                  ? "PostgreSQL (GiST Spatial)"
                  : "PostgreSQL Connected"
                : "Local Spatial Fallback (GiST-Ready)"}
            </span>

            <button
              type="button"
              className={`btn ${gpsPermission === "granted" ? "btn-success" : "btn-warning"}`}
              onClick={requestResponderGps}
            >
              <MapPin size={15} />
              {gpsPermission === "granted"
                ? "Map GPS Active"
                : "Allow Map Location"}
            </button>

            <button
              type="button"
              className={`btn ${desktopPerm === "granted" ? "btn-success" : "btn-warning"}`}
              onClick={handleEnableDesktopAlerts}
              disabled={desktopPerm === "unsupported"}
            >
              <Bell size={15} />
              {desktopPerm === "granted"
                ? "Desktop Alerts ON"
                : desktopPerm === "denied"
                  ? "Alerts Blocked"
                  : desktopPerm === "unsupported"
                    ? "No Browser Alerts"
                    : "Enable Desktop Alerts"}
            </button>

            <button
              type="button"
              className={`btn ${soundEnabled ? "btn-success" : ""}`}
              onClick={() => setSoundEnabled((prev) => !prev)}
            >
              {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
              {soundEnabled ? "Sound ON" : "Sound OFF"}
            </button>

            <button
              type="button"
              className={`btn ${autoRefresh ? "btn-success" : ""}`}
              onClick={() => setAutoRefresh((prev) => !prev)}
            >
              <Radio size={15} />
              {autoRefresh ? "Auto-Refresh: ON (5s)" : "Auto-Refresh: OFF"}
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => loadData(true)}
              disabled={loading}
            >
              <RefreshCw size={15} />
              Refresh{lastUpdated ? ` (${lastUpdated})` : ""}
            </button>

            <button type="button" className="btn" onClick={onLogout}>
              <LogOut size={15} />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <nav className="nav-tabs" aria-label="Responder sections">
        <button
          type="button"
          className={`tab-btn ${activeTab === "dispatch" ? "active" : ""}`}
          onClick={() => setActiveTab("dispatch")}
        >
          <Compass size={17} />
          <span>Dispatch</span>
          {stats.pending + stats.dispatched > 0 && (
            <span className="badge-count">
              {stats.pending + stats.dispatched}
            </span>
          )}
        </button>

        <button
          type="button"
          className={`tab-btn ${activeTab === "pending" ? "active" : ""}`}
          onClick={() => setActiveTab("pending")}
        >
          <BellRing size={17} />
          <span>Pending</span>
          {stats.pending > 0 && (
            <span className="badge-count">{stats.pending}</span>
          )}
        </button>

        <button
          type="button"
          className={`tab-btn ${activeTab === "dispatched" ? "active" : ""}`}
          onClick={() => setActiveTab("dispatched")}
        >
          <Navigation size={17} />
          <span>Dispatched</span>
          {stats.dispatched > 0 && (
            <span className="badge-count" style={{ background: "#d97706" }}>
              {stats.dispatched}
            </span>
          )}
        </button>

        <button
          type="button"
          className={`tab-btn ${activeTab === "rescued" ? "active" : ""}`}
          onClick={() => setActiveTab("rescued")}
        >
          <CheckCircle2 size={17} />
          <span>Rescued</span>
          {stats.rescued > 0 && (
            <span className="badge-count" style={{ background: "#059669" }}>
              {stats.rescued}
            </span>
          )}
        </button>

        <button
          type="button"
          className={`tab-btn ${activeTab === "database" ? "active" : ""}`}
          onClick={() => setActiveTab("database")}
        >
          <Database size={17} />
          <span>DB Setup</span>
        </button>
      </nav>

      <main className="main-content">
        {actionError && (
          <div
            className="banner"
            style={{
              borderColor: "#f87171",
              background: "#fef2f2",
              color: "#991b1b",
            }}
          >
            <span>{actionError}</span>
            <button
              type="button"
              className="btn"
              onClick={() => setActionError(null)}
            >
              Dismiss
            </button>
          </div>
        )}
        {activeTab === "dispatch" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {gpsPermission !== "granted" && (
              <div className="banner">
                <div>
                  <strong>Map Location Permission:</strong> {gpsStatus}. Grant
                  location access to center the operational map on your rescue
                  station and calculate victim distances.
                </div>
                <button
                  type="button"
                  className="btn btn-warning"
                  onClick={requestResponderGps}
                >
                  <MapPin size={14} />
                  Allow Map Location
                </button>
              </div>
            )}

            {latestRoleAlert && (
              <div
                className="banner"
                style={{
                  borderColor: "#fb923c",
                  background: "#fff7ed",
                  color: "#9a3412",
                }}
              >
                <div>
                  <BellRing
                    size={16}
                    style={{ verticalAlign: "middle", marginRight: 6 }}
                  />
                  <strong>
                    NEW {latestRoleAlert.emergencyType.toUpperCase()} ALERT FOR{" "}
                    {ROLE_LABEL[responder.role].toUpperCase()}:
                  </strong>{" "}
                  {latestRoleAlert.reporterName} ({latestRoleAlert.peopleCount}{" "}
                  ppl) at {latestRoleAlert.lat.toFixed(4)},{" "}
                  {latestRoleAlert.lng.toFixed(4)}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  {(() => {
                    const alertTelHref = getCallablePhoneHref(
                      latestRoleAlert.contactPhone
                    );
                    return alertTelHref ? (
                      <a
                        href={alertTelHref}
                        className="btn btn-success"
                        style={{ textDecoration: "none" }}
                      >
                        <PhoneCall size={14} />
                        Call Victim
                      </a>
                    ) : null;
                  })()}
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => {
                      handleNavigateToIncident(latestRoleAlert);
                      setLatestRoleAlert(null);
                    }}
                  >
                    <Navigation size={14} />
                    Navigate Now
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setLatestRoleAlert(null)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {stats.targetedPending > 0 && (
              <div
                className="banner"
                style={{
                  borderColor: "#f87171",
                  background: "#fef2f2",
                  color: "#991b1b",
                }}
              >
                <div>
                  <strong>
                    {stats.targetedPending} active SOS alert
                    {stats.targetedPending > 1 ? "s" : ""} matched for your unit
                    role ({ROLE_LABEL[responder.role]})
                  </strong>
                  {" — "}prioritize these emergencies first.
                </div>
                <button
                  type="button"
                  className="btn btn-warning"
                  onClick={() => setOnlyMyRoleAlerts((prev) => !prev)}
                >
                  {onlyMyRoleAlerts
                    ? "Show All Alerts"
                    : `Filter ${ROLE_LABEL[responder.role]} Alerts`}
                </button>
              </div>
            )}

            {stats.pending > 0 && (
              <div
                className="banner"
                style={{
                  borderColor: "#f87171",
                  background: "#fef2f2",
                  color: "#991b1b",
                }}
              >
                <div>
                  <strong>
                    {stats.pending} incoming victim SOS alert
                    {stats.pending > 1 ? "s" : ""} blinking red on the map!
                  </strong>{" "}
                  Click any blinking red beacon on the map or tap &ldquo;Focus
                  Map&rdquo; to locate the victim.
                </div>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={stats.targetedPending === 0}
                  onClick={() => {
                    const newest = incidents.find(
                      (i) =>
                        i.status === "pending" &&
                        isAlertRelevantToRole(i.emergencyType, responder.role)
                    );
                    if (newest) {
                      handleNavigateToIncident(newest);
                    }
                  }}
                >
                  Navigate to Newest SOS
                </button>
              </div>
            )}

            <div className="stats-grid">
              <button
                type="button"
                className="resource-card"
                style={{ textAlign: "left", cursor: "pointer" }}
                onClick={() => setActiveTab("pending")}
              >
                <div className="muted">Pending SOS Alerts</div>
                <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#dc2626" }}>
                  {stats.pending}
                </div>
              </button>
              <div className="resource-card">
                <div className="muted">Critical Active</div>
                <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#d97706" }}>
                  {stats.criticalActive}
                </div>
              </div>
              <button
                type="button"
                className="resource-card"
                style={{ textAlign: "left", cursor: "pointer" }}
                onClick={() => setActiveTab("dispatched")}
              >
                <div className="muted">Units Dispatched</div>
                <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#0284c7" }}>
                  {stats.dispatched}
                </div>
              </button>
              <button
                type="button"
                className="resource-card"
                style={{ textAlign: "left", cursor: "pointer" }}
                onClick={() => setActiveTab("rescued")}
              >
                <div className="muted">Rescued Victims (View Tab →)</div>
                <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "#059669" }}>
                  {stats.rescued}
                </div>
              </button>
            </div>

            <div className="grid-main">
              <section className="card">
                <div className="card-title">
                  <span>Dispatch Controls &amp; Incident Feed</span>
                  <button
                    type="button"
                    className={`btn ${onlyMyRoleAlerts ? "btn-warning" : ""}`}
                    style={{ padding: "4px 10px", fontSize: "0.75rem" }}
                    onClick={() => setOnlyMyRoleAlerts((prev) => !prev)}
                  >
                    <Bell size={13} />
                    {onlyMyRoleAlerts
                      ? `My Role Only (${ROLE_LABEL[responder.role]})`
                      : "All Emergency Types"}
                  </button>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="dispatch-unit">
                    Assign Rescue Unit ({units.length} registered)
                  </label>
                  {units.length > 0 ? (
                    <select
                      id="dispatch-unit"
                      className="select"
                      value={unitName}
                      onChange={(e) => setUnitName(e.target.value)}
                    >
                      {units.map((u) => (
                        <option key={u.id} value={u.unitName}>
                          {u.unitName} ({u.badgeCode}
                          {u.distanceKm !== undefined
                            ? ` · ${u.distanceKm} km`
                            : ""}
                          )
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="dispatch-unit"
                      className="input"
                      value={unitName}
                      onChange={(e) => setUnitName(e.target.value)}
                      placeholder="e.g., Boat-Team-2 or MedEvac-1"
                    />
                  )}
                </div>

                <div className="row-2" style={{ marginBottom: 14 }}>
                  <div>
                    <label className="form-label" htmlFor="status-filter">
                      Active Status Filter
                    </label>
                    <select
                      id="status-filter"
                      className="select"
                      value={statusFilter}
                      onChange={(e) =>
                        setStatusFilter(
                          e.target.value as "active" | "pending" | "dispatched"
                        )
                      }
                    >
                      <option value="active">All Active (Pending + Dispatched)</option>
                      <option value="pending">Pending Only</option>
                      <option value="dispatched">Dispatched Only</option>
                    </select>
                  </div>
                  <div>
                    <label className="form-label" htmlFor="severity-filter">
                      Severity Filter
                    </label>
                    <select
                      id="severity-filter"
                      className="select"
                      value={severityFilter}
                      onChange={(e) =>
                        setSeverityFilter(e.target.value as "all" | Severity)
                      }
                    >
                      <option value="all">All Severities</option>
                      <option value="critical">Critical</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                    </select>
                  </div>
                </div>

                <div className="incident-table">
                  {activeIncidents.length === 0 ? (
                    <p className="muted">
                      No active SOS alerts right now. Any rescued victims have
                      been moved to the <strong>Rescued Victims</strong> tab.
                    </p>
                  ) : (
                    activeIncidents.map((inc) => renderIncidentCard(inc, true))
                  )}
                </div>
              </section>

              <section className="card">
                <div className="card-title">
                  <span>Live Operational Map (SOS Pins &amp; Responder Units)</span>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span className="muted">{gpsStatus}</span>
                    <button
                      type="button"
                      className="btn"
                      style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                      onClick={handleSaveMyUnitLocation}
                    >
                      <MapPin size={13} />
                      Save Pin as {responder.badgeCode} Base
                    </button>
                  </div>
                </div>
                <p className="muted" style={{ marginTop: 0, marginBottom: 10 }}>
                  Blinking Red = incoming victim SOS, Diamonds = individual
                  responder units (Fire = Orange, NGO = Pink, Medical = Cyan,
                  Flood = Blue, HQ = Purple), Circles = shelters &amp; hospitals.
                </p>
                <RescueMap
                  centerLat={centerLat}
                  centerLng={centerLng}
                  radiusKm={radiusKm}
                  resources={resources}
                  incidents={activeIncidents}
                  queuedItems={[]}
                  responders={units}
                  navigationRoute={activeRoute}
                  highlightedTarget={highlightedTarget}
                  locationLabel="Map Inspection Pin"
                  onPickLocation={(pickedLat, pickedLng) => {
                    setCenterLat(pickedLat);
                    setCenterLng(pickedLng);
                  }}
                />

                {activeRoute && (
                  <div
                    className="resource-card"
                    style={{
                      marginTop: 14,
                      borderColor: "#7dd3fc",
                      background: "#f0f9ff",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <strong style={{ color: "#0369a1" }}>
                          <Navigation
                            size={14}
                            style={{ verticalAlign: "middle", marginRight: 6 }}
                          />
                          Directions: {activeRoute.fromLabel} →{" "}
                          {activeRoute.toLabel}
                        </strong>
                        <div className="muted" style={{ marginTop: 3 }}>
                          {activeRoute.distanceKm} km
                          {activeRoute.durationMinutes !== null
                            ? ` · Est. ${activeRoute.durationMinutes} min drive`
                            : " · Direct compass bearing (road routing offline)"}
                        </div>
                        {activeRoute.distanceKm < 0.03 && (
                          <div
                            style={{
                              marginTop: 8,
                              padding: "8px 10px",
                              borderRadius: 8,
                              background: "#fffbeb",
                              border: "1px solid #f59e0b",
                              color: "#92400e",
                              fontSize: "0.82rem",
                              display: "flex",
                              flexWrap: "wrap",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                            }}
                          >
                            <span>
                              Start and victim are at the exact same coordinates
                              (0 m). Pick another unit or click here to route
                              from a nearby station:
                            </span>
                            {(() => {
                              const altUnit = units.find(
                                (u) =>
                                  Math.abs(u.lat - activeRoute.toLat) > 0.001 ||
                                  Math.abs(u.lng - activeRoute.toLng) > 0.001
                              );
                              const targetInc = incidents.find(
                                (i) => i.id === activeRoute.incidentId
                              );
                              if (!altUnit || !targetInc) return null;
                              return (
                                <button
                                  type="button"
                                  className="btn btn-warning"
                                  style={{
                                    padding: "4px 10px",
                                    fontSize: "0.76rem",
                                  }}
                                  onClick={() => {
                                    setUnitName(altUnit.unitName);
                                    handleNavigateToIncident(targetInc, altUnit);
                                  }}
                                >
                                  Route from {altUnit.unitName}
                                </button>
                              );
                            })()}
                          </div>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <a
                          href={`https://www.google.com/maps/dir/?api=1&origin=${activeRoute.fromLat},${activeRoute.fromLng}&destination=${activeRoute.toLat},${activeRoute.toLng}&travelmode=driving`}
                          target="_blank"
                          rel="noreferrer"
                          className="btn"
                          style={{
                            padding: "4px 10px",
                            fontSize: "0.76rem",
                            textDecoration: "none",
                          }}
                        >
                          <ExternalLink size={12} />
                          Google Maps
                        </a>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: "4px 9px", fontSize: "0.76rem" }}
                          onClick={() => setActiveRoute(null)}
                        >
                          <X size={13} />
                          Clear
                        </button>
                      </div>
                    </div>

                    <ol
                      style={{
                        margin: "10px 0 0",
                        paddingLeft: 18,
                        maxHeight: 190,
                        overflowY: "auto",
                        fontSize: "0.84rem",
                        color: "#1e293b",
                      }}
                    >
                      {activeRoute.steps.map((step, idx) => (
                        <li key={idx} style={{ marginBottom: 4 }}>
                          {step.instruction}
                          {step.distanceMeters > 0 && (
                            <span className="muted" style={{ marginLeft: 6 }}>
                              ({formatStepDistance(step.distanceMeters)})
                            </span>
                          )}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {units.length > 0 && (
                  <>
                    <h3 style={{ fontSize: "0.9rem", margin: "16px 0 8px" }}>
                      Responder Units (Click any unit to highlight on map)
                    </h3>
                    <div className="resource-list" style={{ marginTop: 0 }}>
                      {units.map((u) => {
                        const isSelected =
                          highlightedTarget?.kind === "responder" &&
                          highlightedTarget.id === u.id;
                        return (
                          <div
                            key={u.id}
                            role="button"
                            tabIndex={0}
                            className={`resource-card clickable ${
                              isSelected ? "selected" : ""
                            }`}
                            onClick={() =>
                              setHighlightedTarget({
                                kind: "responder",
                                id: u.id,
                                nonce: Date.now(),
                              })
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setHighlightedTarget({
                                  kind: "responder",
                                  id: u.id,
                                  nonce: Date.now(),
                                });
                              }
                            }}
                          >
                            <div className="resource-header">
                              <span className="tag medium">
                                {u.role.replace("_", " ")}
                              </span>
                              <strong>{u.distanceKm ?? "?"} km</strong>
                            </div>
                            <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>
                              {u.unitName}
                            </div>
                            <div className="muted" style={{ marginTop: 4 }}>
                              {u.badgeCode} · {u.fullName}
                            </div>
                            <div
                              className="muted"
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                marginTop: 6,
                              }}
                            >
                              <span>
                                {u.lat.toFixed(4)}, {u.lng.toFixed(4)}
                              </span>
                              <span
                                style={{
                                  color: isSelected ? "#0369a1" : undefined,
                                }}
                              >
                                {isSelected ? "Highlighted" : "Show on Map"}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {resources.length > 0 && (
                  <>
                    <h3 style={{ fontSize: "0.9rem", margin: "16px 0 8px" }}>
                      Rescue Stations, Fire Stations &amp; Hospitals (Click to
                      highlight on map)
                    </h3>
                    <div className="resource-list" style={{ marginTop: 0 }}>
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
                              <span
                                style={{
                                  color: isSelected ? "#0369a1" : undefined,
                                }}
                              >
                                {isSelected ? "Highlighted" : "Show on Map"}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </section>
            </div>
          </div>
        )}

        {activeTab === "pending" && (
          <section className="card">
            <div className="card-title">
              <span>Pending SOS Requests ({pendingIncidents.length})</span>
              <span className="muted">
                Waiting for unit dispatch — click Mark Rescued when resolved to
                move to Rescued Victims.
              </span>
            </div>
            <div className="incident-table">
              {pendingIncidents.length === 0 ? (
                <p className="muted">No pending SOS requests right now.</p>
              ) : (
                pendingIncidents.map((inc) => renderIncidentCard(inc, true))
              )}
            </div>
          </section>
        )}

        {activeTab === "dispatched" && (
          <section className="card">
            <div className="card-title">
              <span>Dispatched Rescue Operations ({dispatchedIncidents.length})</span>
              <span className="muted">
                Units currently en route — mark rescued once victims are safe.
              </span>
            </div>
            <div className="incident-table">
              {dispatchedIncidents.length === 0 ? (
                <p className="muted">No dispatched operations currently active.</p>
              ) : (
                dispatchedIncidents.map((inc) => renderIncidentCard(inc, true))
              )}
            </div>
          </section>
        )}

        {activeTab === "rescued" && (
          <section className="card">
            <div className="card-title">
              <span>Rescued Victims Archive ({rescuedIncidents.length})</span>
              <span className="muted">
                All rescued victims are moved here automatically from Active
                Dispatch, Pending, and Dispatched pages.
              </span>
            </div>
            <div className="incident-table">
              {rescuedIncidents.length === 0 ? (
                <p className="muted">
                  No rescued victims recorded yet. When you click{" "}
                  <strong>Mark Rescued</strong> on any active alert, it will
                  move here.
                </p>
              ) : (
                rescuedIncidents.map((inc) => renderIncidentCard(inc, false))
              )}
            </div>
          </section>
        )}

        {activeTab === "database" && (
          <section className="card">
            <h2 className="card-title">
              <span>
                Connecting PostgreSQL (<code>cube</code> +{" "}
                <code>earthdistance</code> GiST Spatial Index)
              </span>
            </h2>
            <p className="muted">
              Both the Victim site (<code>/</code>) and Responder site (
              <code>/responder</code>) share the same backend API and database.
              Geo Rescue uses PostgreSQL&apos;s built-in <code>cube</code> +{" "}
              <code>earthdistance</code> <strong>GiST spatial indexes</strong>{" "}
              for point-radius lookups (separate PostGIS extension not
              required) and automatically creates tables and indexes on
              startup. Just set your password in <code>.env.local</code>:
            </p>
            <pre className="code-block">
              {`# .env.local\nDATABASE_URL=postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/postgres`}
            </pre>
            <p className="muted" style={{ marginTop: 12 }}>
              After setting your password in <code>.env.local</code>, restart{" "}
              <code>npm run dev</code> and both portals will use PostgreSQL{" "}
              <code>earth_box()</code> + GiST spatial indexing automatically.
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
