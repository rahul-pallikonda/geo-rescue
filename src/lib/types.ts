export type EmergencyType =
  | "medical"
  | "flood"
  | "fire"
  | "earthquake"
  | "stranded"
  | "other";

export type Severity = "critical" | "high" | "medium";

export type IncidentStatus = "pending" | "dispatched" | "rescued";

export type ResourceCategory =
  | "shelter"
  | "hospital"
  | "fire_station"
  | "rescue_hub";

export interface RescueResource {
  id: string;
  name: string;
  category: ResourceCategory;
  address: string;
  phone: string;
  capacity: number;
  availableSpots: number;
  status: "open" | "limited" | "full";
  lat: number;
  lng: number;
  distanceKm?: number;
}

export interface SosIncident {
  id: string;
  clientId: string;
  reporterName: string;
  contactPhone: string;
  emergencyType: EmergencyType;
  severity: Severity;
  peopleCount: number;
  notes: string;
  imageData?: string;
  voiceData?: string;
  voiceDurationSec?: number;
  victimId?: string;
  victimHeight?: string;
  victimWeight?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  bloodGroup?: string;
  medicalNotes?: string;
  lat: number;
  lng: number;
  status: IncidentStatus;
  assignedUnit?: string;
  queuedOffline: boolean;
  clientCreatedAt: string;
  syncedAt: string;
  distanceKm?: number;
}

export interface CreateSosInput {
  clientId: string;
  reporterName: string;
  contactPhone?: string;
  emergencyType: EmergencyType;
  severity: Severity;
  peopleCount: number;
  notes?: string;
  imageData?: string;
  voiceData?: string;
  voiceDurationSec?: number;
  victimId?: string;
  victimHeight?: string;
  victimWeight?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  bloodGroup?: string;
  medicalNotes?: string;
  lat: number;
  lng: number;
  queuedOffline?: boolean;
  clientCreatedAt?: string;
}

export type StorageBackend = "postgres-postgis" | "local-spatial-fallback";

export type ResponderRole =
  | "coordinator"
  | "paramedic"
  | "flood_rescue"
  | "fire_rescue"
  | "ngo_relief";

export type ResponderUnitStatus = "available" | "dispatched" | "off_duty";

export interface ResponderProfile {
  id: string;
  badgeCode: string;
  fullName: string;
  unitName: string;
  role: ResponderRole;
  status: ResponderUnitStatus;
  lat: number;
  lng: number;
  distanceKm?: number;
}

export interface NearbyResponder {
  id: string;
  unitName: string;
  role: ResponderRole;
  status: ResponderUnitStatus;
  lat: number;
  lng: number;
  distanceKm?: number;
}

export interface VictimProfile {
  id: string;
  loginId: string;
  fullName: string;
  phone: string;
  height: string;
  weight: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  bloodGroup: string;
  medicalNotes: string;
  updatedAt: string;
}

export interface VictimProfileUpdateInput {
  fullName: string;
  phone?: string;
  height?: string;
  weight?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  bloodGroup?: string;
  medicalNotes?: string;
}
