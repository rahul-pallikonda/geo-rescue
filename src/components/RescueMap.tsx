import { useEffect, useRef } from "react";
import L from "leaflet";
import {
  NearbyResponder,
  RescueResource,
  ResponderProfile,
  ResponderRole,
  SosIncident,
} from "@/lib/types";
import { QueuedSosItem } from "@/lib/offlineQueue";
import { NavigationRoute } from "@/lib/navigation";
import { formatAudioDuration, isSafeAudioDataUrl } from "@/lib/media";
import { getCallablePhoneHref } from "@/lib/phone";

export interface MapHighlightTarget {
  kind: "resource" | "responder";
  id: string;
  nonce?: number;
}

interface RescueMapProps {
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  resources: RescueResource[];
  incidents: SosIncident[];
  queuedItems: QueuedSosItem[];
  responders?: Array<ResponderProfile | NearbyResponder>;
  navigationRoute?: NavigationRoute | null;
  highlightedTarget?: MapHighlightTarget | null;
  locationLabel?: string;
  onPickLocation: (lat: number, lng: number) => void;
}

const CATEGORY_COLOR: Record<RescueResource["category"], string> = {
  shelter: "#10b981",
  hospital: "#38bdf8",
  fire_station: "#f97316",
  rescue_hub: "#a855f7",
};

const RESPONDER_ROLE_COLOR: Record<ResponderRole, string> = {
  fire_rescue: "#f97316",
  ngo_relief: "#ec4899",
  paramedic: "#38bdf8",
  flood_rescue: "#3b82f6",
  coordinator: "#a855f7",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export default function RescueMap({
  centerLat,
  centerLng,
  radiusKm,
  resources,
  incidents,
  queuedItems,
  responders = [],
  navigationRoute = null,
  highlightedTarget = null,
  locationLabel = "Your Location",
  onPickLocation,
}: RescueMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const highlightLayerRef = useRef<L.LayerGroup | null>(null);
  const markerLookupRef = useRef<Map<string, L.Layer>>(new Map());
  const lastCenterRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastBaseFingerprintRef = useRef<string>("");
  const lastRouteKeyRef = useRef<string>("");
  const lastHighlightKeyRef = useRef<string>("");
  const onPickRef = useRef(onPickLocation);
  onPickRef.current = onPickLocation;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [centerLat, centerLng],
      zoom: 13,
    });

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(map);

    const baseLayer = L.layerGroup().addTo(map);
    const routeLayer = L.layerGroup().addTo(map);
    const highlightLayer = L.layerGroup().addTo(map);

    map.on("click", (e: L.LeafletMouseEvent) => {
      onPickRef.current(
        Number(e.latlng.lat.toFixed(6)),
        Number(e.latlng.lng.toFixed(6))
      );
    });

    mapRef.current = map;
    baseLayerRef.current = baseLayer;
    routeLayerRef.current = routeLayer;
    highlightLayerRef.current = highlightLayer;
    lastCenterRef.current = { lat: centerLat, lng: centerLng };
    lastBaseFingerprintRef.current = "";
    lastRouteKeyRef.current = "";
    lastHighlightKeyRef.current = "";

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        map.invalidateSize();
      });
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      baseLayerRef.current = null;
      routeLayerRef.current = null;
      highlightLayerRef.current = null;
      markerLookupRef.current.clear();
    };
  }, []);

  // Pan map only when centerLat / centerLng explicitly changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (
      !lastCenterRef.current ||
      lastCenterRef.current.lat !== centerLat ||
      lastCenterRef.current.lng !== centerLng
    ) {
      map.setView([centerLat, centerLng], map.getZoom(), { animate: true });
      lastCenterRef.current = { lat: centerLat, lng: centerLng };
    }
  }, [centerLat, centerLng]);

  // Render markers & circles only when marker data actually changes (prevents 5s blinking/flicker)
  useEffect(() => {
    const layers = baseLayerRef.current;
    if (!layers) return;

    const fingerprint = JSON.stringify({
      centerLat,
      centerLng,
      radiusKm,
      locationLabel,
      resources: resources.map((r) => [r.id, r.lat, r.lng, r.availableSpots, r.distanceKm]),
      incidents: incidents.map((i) => [i.id, i.status, i.lat, i.lng, i.severity, i.assignedUnit, i.distanceKm, Boolean(i.voiceData), i.contactPhone, i.victimHeight, i.victimWeight, i.emergencyContactPhone]),
      queuedItems: queuedItems.map((q) => [q.clientId, q.payload.lat, q.payload.lng, Boolean(q.payload.voiceData)]),
      responders: responders.map((u) => [u.id, u.lat, u.lng, u.status, u.distanceKm]),
    });

    if (fingerprint === lastBaseFingerprintRef.current) {
      return;
    }
    lastBaseFingerprintRef.current = fingerprint;

    layers.clearLayers();
    markerLookupRef.current.clear();

    if (radiusKm < 500) {
      L.circle([centerLat, centerLng], {
        radius: radiusKm * 1000,
        color: "#38bdf8",
        weight: 1.5,
        dashArray: "6 6",
        fillColor: "#38bdf8",
        fillOpacity: 0.05,
      }).addTo(layers);
    }

    L.circleMarker([centerLat, centerLng], {
      radius: 9,
      color: "#ffffff",
      weight: 3,
      fillColor: "#2563eb",
      fillOpacity: 1,
    })
      .bindPopup(
        `<strong>${escapeHtml(locationLabel)}</strong><br/>${centerLat.toFixed(5)}, ${centerLng.toFixed(5)}<br/><small>Click anywhere on map to adjust pin</small>`
      )
      .addTo(layers);

    for (const res of resources) {
      const color = CATEGORY_COLOR[res.category] ?? "#10b981";
      const marker = L.circleMarker([res.lat, res.lng], {
        radius: 8,
        color: "#0f172a",
        weight: 2,
        fillColor: color,
        fillOpacity: 0.95,
      })
        .bindPopup(
          `<strong>${escapeHtml(res.name)}</strong><br/>
          <span>Type: ${escapeHtml(res.category.replace("_", " "))}</span><br/>
          <span>Distance: ${res.distanceKm ?? "?"} km</span><br/>
          <span>Available spots: ${res.availableSpots}/${res.capacity}</span><br/>
          <span>Phone: ${escapeHtml(res.phone || "112")}</span>`
        )
        .addTo(layers);
      markerLookupRef.current.set(`resource:${res.id}`, marker);
    }

    for (const unit of responders) {
      const unitColor = RESPONDER_ROLE_COLOR[unit.role] ?? "#a855f7";
      const badgeCode =
        "badgeCode" in unit && typeof unit.badgeCode === "string"
          ? unit.badgeCode
          : "";
      const fullName =
        "fullName" in unit && typeof unit.fullName === "string"
          ? unit.fullName
          : "";
      const glyph = badgeCode
        ? escapeHtml(badgeCode.slice(4, 5) || "R")
        : escapeHtml(unit.role.slice(0, 1).toUpperCase() || "R");
      const unitIcon = L.divIcon({
        className: "sos-beacon-icon",
        html: `<div style="width:22px;height:22px;border-radius:6px;background:${unitColor};border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:800;color:#090e1a;box-shadow:0 2px 8px rgba(0,0,0,0.45);transform:rotate(45deg);"><span style="transform:rotate(-45deg);">${glyph}</span></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      const marker = L.marker([unit.lat, unit.lng], { icon: unitIcon })
        .bindPopup(
          `<strong>${escapeHtml(unit.unitName)}</strong><br/>
          <span>Role: ${escapeHtml(unit.role.replace("_", " "))} · Status: ${escapeHtml(unit.status)}</span>
          ${badgeCode ? `<br/><span>Badge: ${escapeHtml(badgeCode)}</span>` : ""}
          ${fullName ? `<br/><span>Lead: ${escapeHtml(fullName)}</span>` : ""}
          <br/><span>Base: ${unit.lat.toFixed(4)}, ${unit.lng.toFixed(4)}</span>
          ${unit.distanceKm !== undefined ? `<br/><span>Distance: ${unit.distanceKm} km</span>` : ""}`
        )
        .addTo(layers);
      markerLookupRef.current.set(`responder:${unit.id}`, marker);
    }

    for (const inc of incidents) {
      const safeReporter = escapeHtml(inc.reporterName);
      const safeNotes = inc.notes ? escapeHtml(inc.notes) : "";
      const safeImg =
        inc.imageData && inc.imageData.startsWith("data:image/")
          ? inc.imageData
          : "";
      const safeVoice = isSafeAudioDataUrl(inc.voiceData) ? inc.voiceData : "";
      const telHref = getCallablePhoneHref(inc.contactPhone);
      const iceTelHref = getCallablePhoneHref(inc.emergencyContactPhone);
      const profileSummary = [
        inc.victimHeight ? `H: ${inc.victimHeight}` : "",
        inc.victimWeight ? `W: ${inc.victimWeight}` : "",
        inc.bloodGroup ? `Blood: ${inc.bloodGroup}` : "",
      ]
        .filter(Boolean)
        .join(" · ");

      const popupHtml = `<strong>SOS: ${escapeHtml(inc.emergencyType.toUpperCase())} (${escapeHtml(inc.severity)})</strong><br/>
        <span>Reporter: ${safeReporter} (${inc.peopleCount} ppl)</span><br/>
        <span>Status: ${escapeHtml(inc.status)}</span>
        ${inc.contactPhone ? `<br/><span>Phone: ${escapeHtml(inc.contactPhone)}</span>` : ""}
        ${profileSummary ? `<br/><span>Profile: ${escapeHtml(profileSummary)}</span>` : ""}
        ${inc.emergencyContactPhone ? `<br/><span>ICE: ${escapeHtml(inc.emergencyContactName ? `${inc.emergencyContactName} (${inc.emergencyContactPhone})` : inc.emergencyContactPhone)}</span>` : ""}
        ${inc.distanceKm !== undefined ? `<br/><span>Distance: ${inc.distanceKm} km</span>` : ""}
        ${safeNotes ? `<br/><span>Notes: ${safeNotes}</span>` : ""}
        ${safeImg ? `<br/><img src="${safeImg}" alt="SOS attachment" style="margin-top:6px;width:160px;max-height:110px;object-fit:cover;border-radius:6px;" />` : ""}
        ${safeVoice ? `<br/><div style="margin-top:6px;"><small><strong>Voice Message${inc.voiceDurationSec ? ` (${escapeHtml(formatAudioDuration(inc.voiceDurationSec))})` : ""}:</strong></small><br/><audio controls src="${safeVoice}" style="margin-top:3px;width:200px;height:32px;"></audio></div>` : ""}
        ${telHref ? `<br/><a href="${escapeHtml(telHref)}" style="display:inline-block;margin-top:6px;margin-right:6px;padding:4px 10px;border-radius:6px;background:#10b981;color:#fff;font-weight:600;text-decoration:none;font-size:12px;">Call Victim</a>` : ""}
        ${iceTelHref ? `<a href="${escapeHtml(iceTelHref)}" style="display:inline-block;margin-top:6px;padding:4px 10px;border-radius:6px;background:#d97706;color:#fff;font-weight:600;text-decoration:none;font-size:12px;">Call ICE</a>` : ""}`;

      if (inc.status === "rescued") {
        L.circleMarker([inc.lat, inc.lng], {
          radius: 9,
          color: "#ffffff",
          weight: 2,
          fillColor: "#10b981",
          fillOpacity: 0.92,
        })
          .bindPopup(popupHtml)
          .addTo(layers);
      } else {
        const beaconIcon = L.divIcon({
          className: "sos-beacon-icon",
          html: `<div class="sos-beacon ${inc.status}"><span class="sos-beacon-ring"></span><span class="sos-beacon-core"></span></div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });

        L.marker([inc.lat, inc.lng], { icon: beaconIcon })
          .bindPopup(popupHtml)
          .addTo(layers);
      }
    }

    for (const item of queuedItems) {
      L.circleMarker([item.payload.lat, item.payload.lng], {
        radius: 10,
        color: "#f59e0b",
        weight: 3,
        dashArray: "4 3",
        fillColor: "#f59e0b",
        fillOpacity: 0.5,
      })
        .bindPopup(
          `<strong>QUEUED (OFFLINE)</strong><br/>
          <span>${escapeHtml(item.payload.emergencyType.toUpperCase())} — ${escapeHtml(item.payload.reporterName)}</span><br/>
          <span>Waiting for signal to sync</span>`
        )
        .addTo(layers);
    }
  }, [
    centerLat,
    centerLng,
    radiusKm,
    resources,
    incidents,
    queuedItems,
    responders,
    locationLabel,
  ]);

  // Separate route layer so navigation never flickers on background data polls
  useEffect(() => {
    const map = mapRef.current;
    const routeLayer = routeLayerRef.current;
    if (!map || !routeLayer) return;

    const routeKey = navigationRoute
      ? `${navigationRoute.incidentId}:${navigationRoute.fromLat},${navigationRoute.fromLng}:${navigationRoute.toLat},${navigationRoute.toLng}:${navigationRoute.coordinates.length}`
      : "";

    if (routeKey === lastRouteKeyRef.current) {
      return;
    }
    lastRouteKeyRef.current = routeKey;
    routeLayer.clearLayers();

    if (!navigationRoute || navigationRoute.coordinates.length < 2) {
      return;
    }

    L.polyline(navigationRoute.coordinates, {
      color: navigationRoute.isDirectFallback ? "#f59e0b" : "#0284c7",
      weight: 9,
      opacity: 0.35,
    }).addTo(routeLayer);

    const routeLine = L.polyline(navigationRoute.coordinates, {
      color: navigationRoute.isDirectFallback ? "#fbbf24" : "#38bdf8",
      weight: 4,
      opacity: 0.98,
      dashArray: navigationRoute.isDirectFallback ? "8 6" : undefined,
    })
      .bindPopup(
        `<strong>Route: ${escapeHtml(navigationRoute.fromLabel)} → ${escapeHtml(navigationRoute.toLabel)}</strong><br/>
        <span>Distance: ${navigationRoute.distanceKm} km${
          navigationRoute.durationMinutes !== null
            ? ` · ETA ~${navigationRoute.durationMinutes} min`
            : " (direct bearing)"
        }</span>`
      )
      .addTo(routeLayer);

    L.circleMarker([navigationRoute.fromLat, navigationRoute.fromLng], {
      radius: 7,
      color: "#ffffff",
      weight: 2,
      fillColor: "#38bdf8",
      fillOpacity: 1,
    })
      .bindPopup(`<strong>Start: ${escapeHtml(navigationRoute.fromLabel)}</strong>`)
      .addTo(routeLayer);

    const sameSpot =
      Math.abs(navigationRoute.fromLat - navigationRoute.toLat) < 0.0002 &&
      Math.abs(navigationRoute.fromLng - navigationRoute.toLng) < 0.0002;

    if (sameSpot) {
      map.setView([navigationRoute.toLat, navigationRoute.toLng], 15, {
        animate: true,
      });
    } else {
      map.fitBounds(routeLine.getBounds(), { padding: [45, 45], maxZoom: 15 });
    }
  }, [navigationRoute]);

  // Highlight selected facility or responder unit and open its popup
  useEffect(() => {
    const map = mapRef.current;
    const highlightLayer = highlightLayerRef.current;
    if (!map || !highlightLayer) return;

    const key = highlightedTarget
      ? `${highlightedTarget.kind}:${highlightedTarget.id}:${highlightedTarget.nonce ?? 0}`
      : "";
    if (key === lastHighlightKeyRef.current) {
      return;
    }
    lastHighlightKeyRef.current = key;
    highlightLayer.clearLayers();

    if (!highlightedTarget) return;

    const targetItem =
      highlightedTarget.kind === "resource"
        ? resources.find((r) => r.id === highlightedTarget.id)
        : responders.find((u) => u.id === highlightedTarget.id);

    if (!targetItem) return;

    const ringIcon = L.divIcon({
      className: "sos-beacon-icon",
      html: `<div class="map-highlight-ring"></div>`,
      iconSize: [44, 44],
      iconAnchor: [22, 22],
    });
    L.marker([targetItem.lat, targetItem.lng], {
      icon: ringIcon,
      interactive: false,
    }).addTo(highlightLayer);

    map.setView([targetItem.lat, targetItem.lng], Math.max(map.getZoom(), 14), {
      animate: true,
    });

    const layer = markerLookupRef.current.get(
      `${highlightedTarget.kind}:${highlightedTarget.id}`
    );
    if (layer && "openPopup" in layer && typeof layer.openPopup === "function") {
      layer.openPopup();
    }
  }, [highlightedTarget, resources, responders]);

  return (
    <div
      ref={containerRef}
      className="map-wrap"
      aria-label="Geo Rescue Interactive Map"
    />
  );
}
