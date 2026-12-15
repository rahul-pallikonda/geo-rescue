import { haversineKm } from "./spatial";

export interface RouteStep {
  instruction: string;
  distanceMeters: number;
  durationSeconds: number;
}

export interface NavigationRoute {
  incidentId: string;
  fromLabel: string;
  fromLat: number;
  fromLng: number;
  toLabel: string;
  toLat: number;
  toLng: number;
  coordinates: Array<[number, number]>;
  distanceKm: number;
  durationMinutes: number | null;
  steps: RouteStep[];
  isDirectFallback: boolean;
}

interface OsrmStep {
  distance?: number;
  duration?: number;
  name?: string;
  maneuver?: {
    type?: string;
    modifier?: string;
  };
}

interface OsrmResponse {
  code?: string;
  routes?: Array<{
    distance?: number;
    duration?: number;
    geometry?: {
      coordinates?: Array<[number, number]>;
    };
    legs?: Array<{
      steps?: OsrmStep[];
    }>;
  }>;
}

function compassBearing(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): string {
  const lat1 = (fromLat * Math.PI) / 180;
  const lat2 = (toLat * Math.PI) / 180;
  const dLng = ((toLng - fromLng) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return `${dirs[Math.round(deg / 45) % 8]} (${Math.round(deg)}°)`;
}

function formatStepInstruction(step: OsrmStep): string {
  const type = step.maneuver?.type ?? "continue";
  const mod = step.maneuver?.modifier
    ? ` ${step.maneuver.modifier}`
    : "";
  const road = step.name?.trim() ? ` onto ${step.name.trim()}` : "";

  if (type === "depart") {
    return `Depart${mod}${step.name?.trim() ? ` on ${step.name.trim()}` : ""}`;
  }
  if (type === "arrive") {
    return "Arrive at victim SOS location";
  }
  if (type === "turn" || type === "end of road" || type === "fork") {
    return `Turn${mod}${road}`;
  }
  if (type === "roundabout" || type === "rotary") {
    return `Enter roundabout${road}`;
  }
  return `Continue${mod}${road}`;
}

export function formatStepDistance(meters: number): string {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}

export async function fetchNavigationRoute(params: {
  incidentId: string;
  fromLat: number;
  fromLng: number;
  fromLabel: string;
  toLat: number;
  toLng: number;
  toLabel: string;
}): Promise<NavigationRoute> {
  const { incidentId, fromLat, fromLng, fromLabel, toLat, toLng, toLabel } =
    params;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson&steps=true`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Routing status ${res.status}`);
    }
    const data = (await res.json()) as OsrmResponse;
    const route = data.routes?.[0];
    const rawCoords = route?.geometry?.coordinates;
    if (data.code !== "Ok" || !route || !rawCoords || rawCoords.length < 2) {
      throw new Error("No driving route returned");
    }

    const coordinates: Array<[number, number]> = rawCoords.map(([lng, lat]) => [
      lat,
      lng,
    ]);
    const steps: RouteStep[] = (route.legs?.[0]?.steps ?? []).map((s) => ({
      instruction: formatStepInstruction(s),
      distanceMeters: Math.round(s.distance ?? 0),
      durationSeconds: Math.round(s.duration ?? 0),
    }));

    return {
      incidentId,
      fromLabel,
      fromLat,
      fromLng,
      toLabel,
      toLat,
      toLng,
      coordinates,
      distanceKm: Math.round(((route.distance ?? 0) / 1000) * 100) / 100,
      durationMinutes: Math.max(1, Math.round((route.duration ?? 0) / 60)),
      steps,
      isDirectFallback: false,
    };
  } catch {
    const directKm = haversineKm(fromLat, fromLng, toLat, toLng);
    const bearing = compassBearing(fromLat, fromLng, toLat, toLng);
    return {
      incidentId,
      fromLabel,
      fromLat,
      fromLng,
      toLabel,
      toLat,
      toLng,
      coordinates: [
        [fromLat, fromLng],
        [toLat, toLng],
      ],
      distanceKm: directKm,
      durationMinutes: null,
      steps: [
        {
          instruction: `Head ${bearing} directly toward victim location`,
          distanceMeters: Math.round(directKm * 1000),
          durationSeconds: 0,
        },
        {
          instruction: "Arrive at victim SOS coordinates",
          distanceMeters: 0,
          durationSeconds: 0,
        },
      ],
      isDirectFallback: true,
    };
  } finally {
    clearTimeout(timer);
  }
}
