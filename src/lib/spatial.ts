import { RescueResource } from "./types";

const EARTH_RADIUS_KM = 6371;

export function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export function boundingBoxForRadius(
  lat: number,
  lng: number,
  radiusKm: number
): BoundingBox {
  const latDelta = radiusKm / 111.32;
  const cosLat = Math.max(0.01, Math.cos(toRadians(lat)));
  const lngDelta = radiusKm / (111.32 * cosLat);
  return {
    minLat: lat - latDelta,
    maxLat: lat + latDelta,
    minLng: lng - lngDelta,
    maxLng: lng + lngDelta,
  };
}

/**
 * Queries spatial points using an R-tree-style bounding-box prefilter
 * followed by exact Haversine distance ranking (mirrors PostGIS GiST + ST_DWithin).
 */
export function queryNearbySpatial<T extends { lat: number; lng: number }>(
  items: T[],
  lat: number,
  lng: number,
  radiusKm: number,
  limit = 20
): Array<T & { distanceKm: number }> {
  const box = boundingBoxForRadius(lat, lng, radiusKm);
  const candidates: Array<T & { distanceKm: number }> = [];

  for (const item of items) {
    if (
      item.lat < box.minLat ||
      item.lat > box.maxLat ||
      item.lng < box.minLng ||
      item.lng > box.maxLng
    ) {
      continue;
    }
    const distanceKm = haversineKm(lat, lng, item.lat, item.lng);
    if (distanceKm <= radiusKm) {
      candidates.push({ ...item, distanceKm });
    }
  }

  candidates.sort((a, b) => a.distanceKm - b.distanceKm);
  return candidates.slice(0, limit);
}

export const DEFAULT_RESOURCES: RescueResource[] = [
  {
    id: "res-1",
    name: "Central Disaster Relief Shelter",
    category: "shelter",
    address: "Sector 4 Civic Center, Main Relief Road",
    phone: "+91-112-4001",
    capacity: 350,
    availableSpots: 142,
    status: "open",
    lat: 12.9716,
    lng: 77.5946,
  },
  {
    id: "res-2",
    name: "St. Jude Emergency Trauma Hospital",
    category: "hospital",
    address: "18 Health Corridor, East Wing",
    phone: "+91-108-2210",
    capacity: 120,
    availableSpots: 28,
    status: "open",
    lat: 12.9784,
    lng: 77.6408,
  },
  {
    id: "res-3",
    name: "Metro Fire & Rapid Rescue Station",
    category: "fire_station",
    address: "West Ring Junction, Gate 2",
    phone: "+91-101-7780",
    capacity: 45,
    availableSpots: 18,
    status: "open",
    lat: 12.9592,
    lng: 77.5712,
  },
  {
    id: "res-4",
    name: "North District Evacuation Hub",
    category: "rescue_hub",
    address: "Highland Grounds, North Avenue",
    phone: "+91-1070-991",
    capacity: 500,
    availableSpots: 310,
    status: "open",
    lat: 12.9985,
    lng: 77.592,
  },
  {
    id: "res-5",
    name: "South Riverbank Community Shelter",
    category: "shelter",
    address: "Riverside School Campus, Block B",
    phone: "+91-1077-554",
    capacity: 220,
    availableSpots: 40,
    status: "limited",
    lat: 12.9352,
    lng: 77.6245,
  },
  {
    id: "res-6",
    name: "City General Emergency Care",
    category: "hospital",
    address: "South Ring Medical Plaza",
    phone: "+91-108-8844",
    capacity: 160,
    availableSpots: 12,
    status: "limited",
    lat: 12.9445,
    lng: 77.581,
  },
  {
    id: "hyd-res-1",
    name: "NIMS Emergency Trauma Hospital",
    category: "hospital",
    address: "Panjagutta, Hyderabad, Telangana",
    phone: "+91-40-23489000",
    capacity: 220,
    availableSpots: 46,
    status: "open",
    lat: 17.4215,
    lng: 78.4547,
  },
  {
    id: "hyd-res-2",
    name: "GHMC Central Disaster Relief Shelter",
    category: "shelter",
    address: "Khairatabad Civic Grounds, Hyderabad, Telangana",
    phone: "+91-40-21111111",
    capacity: 450,
    availableSpots: 215,
    status: "open",
    lat: 17.4106,
    lng: 78.4608,
  },
  {
    id: "hyd-res-3",
    name: "Telangana State Fire & Rescue Station",
    category: "fire_station",
    address: "Abids / Nampally Road, Hyderabad, Telangana",
    phone: "101",
    capacity: 60,
    availableSpots: 24,
    status: "open",
    lat: 17.3916,
    lng: 78.4712,
  },
  {
    id: "hyd-res-4",
    name: "Gachibowli Stadium Evacuation Hub",
    category: "rescue_hub",
    address: "Gachibowli, Hyderabad, Telangana",
    phone: "1070",
    capacity: 700,
    availableSpots: 420,
    status: "open",
    lat: 17.4435,
    lng: 78.3498,
  },
  {
    id: "hyd-res-5",
    name: "Uppal Community Flood Shelter",
    category: "shelter",
    address: "Uppal Ring Road, Hyderabad, Telangana",
    phone: "1077",
    capacity: 280,
    availableSpots: 95,
    status: "open",
    lat: 17.4058,
    lng: 78.5591,
  },
  {
    id: "hyd-res-6",
    name: "Jubilee Hills Emergency Medical Center",
    category: "hospital",
    address: "Jubilee Hills Road No. 36, Hyderabad, Telangana",
    phone: "108",
    capacity: 180,
    availableSpots: 34,
    status: "open",
    lat: 17.4165,
    lng: 78.4126,
  },
];
