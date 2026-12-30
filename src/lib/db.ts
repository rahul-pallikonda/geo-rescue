import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Pool } from "pg";
import {
  CreateSosInput,
  IncidentStatus,
  NearbyResponder,
  RescueResource,
  ResponderProfile,
  ResponderRole,
  ResponderUnitStatus,
  SosIncident,
  StorageBackend,
  VictimProfile,
  VictimProfileUpdateInput,
} from "./types";
import { hashPassword, verifyPassword } from "./auth";
import {
  DEFAULT_RESOURCES,
  haversineKm,
  queryNearbySpatial,
} from "./spatial";

interface StoredResponder extends ResponderProfile {
  passwordHash: string;
}

interface StoredVictim extends VictimProfile {
  passwordHash: string;
}

interface LocalStore {
  resources: RescueResource[];
  incidents: SosIncident[];
  responders: StoredResponder[];
  victims: StoredVictim[];
}

const DEFAULT_RESPONDER_SEEDS: Array<
  Omit<ResponderProfile, "distanceKm"> & { defaultPassword: string }
> = [
  {
    id: "resp-1",
    badgeCode: "RES-ALPHA",
    fullName: "Capt. Vikram Rao",
    unitName: "Command HQ Alpha-1",
    role: "coordinator",
    status: "available",
    lat: 12.9716,
    lng: 77.5946,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-2",
    badgeCode: "RES-MED1",
    fullName: "Dr. Meera Nair",
    unitName: "MedEvac Ambulance-1",
    role: "paramedic",
    status: "available",
    lat: 12.9445,
    lng: 77.581,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-3",
    badgeCode: "RES-BOAT1",
    fullName: "Sgt. Kiran Das",
    unitName: "Flood Boat Team-2",
    role: "flood_rescue",
    status: "available",
    lat: 12.9352,
    lng: 77.6245,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-4",
    badgeCode: "RES-FIRE1",
    fullName: "Lt. Rohan Verma",
    unitName: "Fire & Search Squad-3",
    role: "fire_rescue",
    status: "available",
    lat: 12.9592,
    lng: 77.5712,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-5",
    badgeCode: "RES-NGO1",
    fullName: "Ananya Sen",
    unitName: "HopeRelief NGO Unit",
    role: "ngo_relief",
    status: "available",
    lat: 12.9845,
    lng: 77.632,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-hyd-1",
    badgeCode: "HYD-CMD1",
    fullName: "Rajesh Reddy",
    unitName: "Telangana SDMA Command HQ (Secunderabad)",
    role: "coordinator",
    status: "available",
    lat: 17.4399,
    lng: 78.4983,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-hyd-2",
    badgeCode: "HYD-FIRE1",
    fullName: "Srinivas Goud",
    unitName: "Telangana Fire & Rescue Squad (Banjara Hills)",
    role: "fire_rescue",
    status: "available",
    lat: 17.4239,
    lng: 78.4483,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-hyd-3",
    badgeCode: "HYD-NGO1",
    fullName: "Farah Fatima",
    unitName: "Deccan Relief NGO Unit (Madhapur)",
    role: "ngo_relief",
    status: "available",
    lat: 17.4486,
    lng: 78.3908,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-hyd-4",
    badgeCode: "HYD-MED1",
    fullName: "Dr. Karthikeya Rao",
    unitName: "Hyderabad MedEvac Unit (Koti)",
    role: "paramedic",
    status: "available",
    lat: 17.3811,
    lng: 78.481,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-hyd-5",
    badgeCode: "HYD-BOAT1",
    fullName: "Mahesh Yadav",
    unitName: "Hussain Sagar Flood Boat Team",
    role: "flood_rescue",
    status: "available",
    lat: 17.4239,
    lng: 78.4738,
    defaultPassword: "rescue123",
  },
  {
    id: "resp-wgl-1",
    badgeCode: "WGL-RES1",
    fullName: "Kavitha Naik",
    unitName: "Warangal Rapid Rescue Unit (Telangana)",
    role: "fire_rescue",
    status: "available",
    lat: 17.9689,
    lng: 79.5941,
    defaultPassword: "rescue123",
  },
];

function buildDefaultStoredResponders(): StoredResponder[] {
  return DEFAULT_RESPONDER_SEEDS.map(({ defaultPassword, ...profile }) => ({
    ...profile,
    passwordHash: hashPassword(defaultPassword),
  }));
}

const DATA_FILE = path.join(process.cwd(), ".geo-rescue-data.json");

let pgPool: Pool | null = null;
let schemaReadyPromise: Promise<void> | null = null;

function shouldUseSsl(connectionString: string): boolean {
  if (process.env.DATABASE_SSL === "false") return false;
  if (process.env.DATABASE_SSL === "true") return true;
  if (connectionString.includes("sslmode=disable")) return false;
  if (connectionString.includes("sslmode=require")) return true;
  try {
    const parsed = new URL(connectionString);
    return parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost";
  } catch {
    return false;
  }
}

function getPool(): Pool | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || url.includes("YOUR_PASSWORD")) return null;
  if (!pgPool) {
    pgPool = new Pool({
      connectionString: url,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ssl: shouldUseSsl(url) ? { rejectUnauthorized: false } : undefined,
    });
  }
  return pgPool;
}

async function ensureSchema(pool: Pool): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await pool.query(`CREATE EXTENSION IF NOT EXISTS cube;`);
      await pool.query(`CREATE EXTENSION IF NOT EXISTS earthdistance;`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS rescue_resources (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL CHECK (category IN ('shelter', 'hospital', 'fire_station', 'rescue_hub')),
          address TEXT NOT NULL,
          phone TEXT,
          capacity INTEGER NOT NULL DEFAULT 0,
          available_spots INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'limited', 'full')),
          lat DOUBLE PRECISION NOT NULL,
          lng DOUBLE PRECISION NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_rescue_resources_earth_gist
          ON rescue_resources USING GIST (ll_to_earth(lat, lng));
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sos_incidents (
          id TEXT PRIMARY KEY,
          client_id TEXT UNIQUE NOT NULL,
          reporter_name TEXT NOT NULL,
          contact_phone TEXT,
          emergency_type TEXT NOT NULL CHECK (
            emergency_type IN ('medical', 'flood', 'fire', 'earthquake', 'stranded', 'other')
          ),
          severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium')),
          people_count INTEGER NOT NULL DEFAULT 1,
          notes TEXT,
          image_data TEXT,
          voice_data TEXT,
          voice_duration_sec INTEGER,
          victim_id TEXT,
          victim_height TEXT,
          victim_weight TEXT,
          emergency_contact_name TEXT,
          emergency_contact_phone TEXT,
          blood_group TEXT,
          medical_notes TEXT,
          lat DOUBLE PRECISION NOT NULL,
          lng DOUBLE PRECISION NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'rescued')),
          assigned_unit TEXT,
          queued_offline BOOLEAN NOT NULL DEFAULT FALSE,
          client_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS image_data TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS voice_data TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS voice_duration_sec INTEGER;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS victim_id TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS victim_height TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS victim_weight TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS blood_group TEXT;`);
      await pool.query(`ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS medical_notes TEXT;`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS victims (
          id TEXT PRIMARY KEY,
          login_id TEXT UNIQUE NOT NULL,
          full_name TEXT NOT NULL,
          phone TEXT,
          height TEXT,
          weight TEXT,
          emergency_contact_name TEXT,
          emergency_contact_phone TEXT,
          blood_group TEXT,
          medical_notes TEXT,
          password_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_sos_incidents_earth_gist
          ON sos_incidents USING GIST (ll_to_earth(lat, lng));
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_sos_incidents_status
          ON sos_incidents (status, synced_at DESC);
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS responders (
          id TEXT PRIMARY KEY,
          badge_code TEXT UNIQUE NOT NULL,
          full_name TEXT NOT NULL,
          unit_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('coordinator', 'paramedic', 'flood_rescue', 'fire_rescue', 'ngo_relief')),
          password_hash TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'dispatched', 'off_duty')),
          lat DOUBLE PRECISION NOT NULL,
          lng DOUBLE PRECISION NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`ALTER TABLE responders DROP CONSTRAINT IF EXISTS responders_role_check;`);
      await pool.query(`
        ALTER TABLE responders ADD CONSTRAINT responders_role_check
          CHECK (role IN ('coordinator', 'paramedic', 'flood_rescue', 'fire_rescue', 'ngo_relief'));
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_responders_earth_gist
          ON responders USING GIST (ll_to_earth(lat, lng));
      `);
      for (const res of DEFAULT_RESOURCES) {
        await pool.query(
          `INSERT INTO rescue_resources (
            id, name, category, address, phone, capacity, available_spots, status, lat, lng
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (id) DO NOTHING`,
          [
            res.id,
            res.name,
            res.category,
            res.address,
            res.phone,
            res.capacity,
            res.availableSpots,
            res.status,
            res.lat,
            res.lng,
          ]
        );
      }
      for (const seed of DEFAULT_RESPONDER_SEEDS) {
        await pool.query(
          `INSERT INTO responders (
            id, badge_code, full_name, unit_name, role, password_hash, status, lat, lng
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (badge_code) DO NOTHING`,
          [
            seed.id,
            seed.badgeCode,
            seed.fullName,
            seed.unitName,
            seed.role,
            hashPassword(seed.defaultPassword),
            seed.status,
            seed.lat,
            seed.lng,
          ]
        );
      }
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

function readLocalStore(): LocalStore {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, "utf8");
      const parsed = JSON.parse(raw) as Partial<LocalStore>;
      return {
        resources:
          Array.isArray(parsed.resources) && parsed.resources.length > 0
            ? parsed.resources
            : [...DEFAULT_RESOURCES],
        incidents: Array.isArray(parsed.incidents) ? parsed.incidents : [],
        responders:
          Array.isArray(parsed.responders) && parsed.responders.length > 0
            ? parsed.responders
            : buildDefaultStoredResponders(),
        victims: Array.isArray(parsed.victims) ? parsed.victims : [],
      };
    }
  } catch {
    // Fallback to clean seed if file is unreadable
  }
  return {
    resources: [...DEFAULT_RESOURCES],
    incidents: [],
    responders: buildDefaultStoredResponders(),
    victims: [],
  };
}

function writeLocalStore(store: LocalStore): void {
  fs.writeFileSync(DATA_FILE, JSON.stringify(store, null, 2), "utf8");
}

function mapResourceRow(row: Record<string, unknown>): RescueResource {
  return {
    id: String(row.id),
    name: String(row.name),
    category: row.category as RescueResource["category"],
    address: String(row.address),
    phone: String(row.phone ?? ""),
    capacity: Number(row.capacity ?? 0),
    availableSpots: Number(row.available_spots ?? 0),
    status: (row.status as RescueResource["status"]) ?? "open",
    lat: Number(row.lat),
    lng: Number(row.lng),
    distanceKm:
      row.distance_km !== undefined ? Number(row.distance_km) : undefined,
  };
}

function mapIncidentRow(row: Record<string, unknown>): SosIncident {
  return {
    id: String(row.id),
    clientId: String(row.client_id),
    reporterName: String(row.reporter_name),
    contactPhone: String(row.contact_phone ?? ""),
    emergencyType: row.emergency_type as SosIncident["emergencyType"],
    severity: row.severity as SosIncident["severity"],
    peopleCount: Number(row.people_count ?? 1),
    notes: String(row.notes ?? ""),
    imageData: row.image_data ? String(row.image_data) : undefined,
    voiceData: row.voice_data ? String(row.voice_data) : undefined,
    voiceDurationSec:
      row.voice_duration_sec !== null && row.voice_duration_sec !== undefined
        ? Number(row.voice_duration_sec)
        : undefined,
    victimId: row.victim_id ? String(row.victim_id) : undefined,
    victimHeight: row.victim_height ? String(row.victim_height) : undefined,
    victimWeight: row.victim_weight ? String(row.victim_weight) : undefined,
    emergencyContactName: row.emergency_contact_name
      ? String(row.emergency_contact_name)
      : undefined,
    emergencyContactPhone: row.emergency_contact_phone
      ? String(row.emergency_contact_phone)
      : undefined,
    bloodGroup: row.blood_group ? String(row.blood_group) : undefined,
    medicalNotes: row.medical_notes ? String(row.medical_notes) : undefined,
    lat: Number(row.lat),
    lng: Number(row.lng),
    status: row.status as IncidentStatus,
    assignedUnit: row.assigned_unit ? String(row.assigned_unit) : undefined,
    queuedOffline: Boolean(row.queued_offline),
    clientCreatedAt: new Date(String(row.client_created_at)).toISOString(),
    syncedAt: new Date(String(row.synced_at)).toISOString(),
    distanceKm:
      row.distance_km !== undefined ? Number(row.distance_km) : undefined,
  };
}

export async function getStorageBackend(): Promise<{
  backend: StorageBackend;
  postgisReady: boolean;
}> {
  const pool = getPool();
  if (!pool) {
    return { backend: "local-spatial-fallback", postgisReady: false };
  }
  try {
    await ensureSchema(pool);
    const res = await pool.query(
      "SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname IN ('earthdistance', 'postgis')) AS has_spatial"
    );
    return {
      backend: "postgres-postgis",
      postgisReady: Boolean(res.rows[0]?.has_spatial),
    };
  } catch {
    return { backend: "local-spatial-fallback", postgisReady: false };
  }
}

export async function findNearbyResources(
  lat: number,
  lng: number,
  radiusKm = 25,
  category?: string
): Promise<{
  resources: RescueResource[];
  backend: StorageBackend;
}> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const radiusMeters = radiusKm * 1000;
      const params: unknown[] = [lat, lng, radiusMeters];
      let categoryClause = "";
      if (category && category !== "all") {
        params.push(category);
        categoryClause = `AND category = $${params.length}`;
      }

      // Uses GiST spatial index via earth_box() @> ll_to_earth(lat, lng)
      const query = `
        SELECT
          id,
          name,
          category,
          address,
          phone,
          capacity,
          available_spots,
          status,
          lat,
          lng,
          ROUND(
            (earth_distance(ll_to_earth($1, $2), ll_to_earth(lat, lng)) / 1000.0)::numeric,
            2
          ) AS distance_km
        FROM rescue_resources
        WHERE earth_box(ll_to_earth($1, $2), $3) @> ll_to_earth(lat, lng)
          AND earth_distance(ll_to_earth($1, $2), ll_to_earth(lat, lng)) <= $3
          ${categoryClause}
        ORDER BY distance_km ASC
        LIMIT 20;
      `;
      const result = await pool.query(query, params);
      const resources = result.rows.map(mapResourceRow);
      return { resources, backend: "postgres-postgis" };
    } catch {
      // Fall back to local spatial engine if Postgres isn't initialized yet
    }
  }

  const store = readLocalStore();
  let poolItems = store.resources;
  if (category && category !== "all") {
    poolItems = poolItems.filter((r) => r.category === category);
  }
  const nearby = queryNearbySpatial(poolItems, lat, lng, radiusKm, 20);
  return { resources: nearby, backend: "local-spatial-fallback" };
}

export async function findNearbyResponders(
  lat: number,
  lng: number,
  radiusKm = 25,
  role?: string
): Promise<{
  responders: NearbyResponder[];
  backend: StorageBackend;
}> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const radiusMeters = radiusKm * 1000;
      const params: unknown[] = [lat, lng, radiusMeters];
      let roleClause = "";
      if (role && role !== "all") {
        params.push(role);
        roleClause = `AND role = $${params.length}`;
      }

      const query = `
        SELECT
          id,
          unit_name,
          role,
          status,
          lat,
          lng,
          ROUND(
            (earth_distance(ll_to_earth($1, $2), ll_to_earth(lat, lng)) / 1000.0)::numeric,
            2
          ) AS distance_km
        FROM responders
        WHERE status <> 'off_duty'
          AND earth_box(ll_to_earth($1, $2), $3) @> ll_to_earth(lat, lng)
          AND earth_distance(ll_to_earth($1, $2), ll_to_earth(lat, lng)) <= $3
          ${roleClause}
        ORDER BY distance_km ASC
        LIMIT 20;
      `;
      const result = await pool.query(query, params);
      const responders: NearbyResponder[] = result.rows.map((row) => ({
        id: String(row.id),
        unitName: String(row.unit_name),
        role: row.role as ResponderRole,
        status: row.status as ResponderUnitStatus,
        lat: Number(row.lat),
        lng: Number(row.lng),
        distanceKm:
          row.distance_km !== undefined ? Number(row.distance_km) : undefined,
      }));
      return { responders, backend: "postgres-postgis" };
    } catch {
      // Fall back to local spatial engine
    }
  }

  const store = readLocalStore();
  let poolUnits = store.responders.filter((r) => r.status !== "off_duty");
  if (role && role !== "all") {
    poolUnits = poolUnits.filter((r) => r.role === role);
  }
  const nearby = queryNearbySpatial(poolUnits, lat, lng, radiusKm, 20).map(
    (u): NearbyResponder => ({
      id: u.id,
      unitName: u.unitName,
      role: u.role,
      status: u.status,
      lat: u.lat,
      lng: u.lng,
      distanceKm: u.distanceKm,
    })
  );
  return { responders: nearby, backend: "local-spatial-fallback" };
}

export async function listIncidents(
  lat?: number,
  lng?: number,
  radiusKm = 100
): Promise<{
  incidents: SosIncident[];
  backend: StorageBackend;
}> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      if (lat !== undefined && lng !== undefined) {
        const query = `
          SELECT
            id, client_id, reporter_name, contact_phone, emergency_type,
            severity, people_count, notes, image_data, voice_data, voice_duration_sec, victim_id, victim_height, victim_weight, emergency_contact_name, emergency_contact_phone, blood_group, medical_notes, lat, lng, status, assigned_unit,
            queued_offline, client_created_at, synced_at,
            ROUND(
              (earth_distance(ll_to_earth($1, $2), ll_to_earth(lat, lng)) / 1000.0)::numeric,
              2
            ) AS distance_km
          FROM sos_incidents
          WHERE earth_box(ll_to_earth($1, $2), $3) @> ll_to_earth(lat, lng)
            AND earth_distance(ll_to_earth($1, $2), ll_to_earth(lat, lng)) <= $3
          ORDER BY synced_at DESC
          LIMIT 100;
        `;
        const res = await pool.query(query, [lat, lng, radiusKm * 1000]);
        return {
          incidents: res.rows.map(mapIncidentRow),
          backend: "postgres-postgis",
        };
      }
      const res = await pool.query(
        `SELECT id, client_id, reporter_name, contact_phone, emergency_type,
                severity, people_count, notes, image_data, voice_data, voice_duration_sec, victim_id, victim_height, victim_weight, emergency_contact_name, emergency_contact_phone, blood_group, medical_notes, lat, lng, status, assigned_unit,
                queued_offline, client_created_at, synced_at
         FROM sos_incidents
         ORDER BY synced_at DESC
         LIMIT 100;`
      );
      return {
        incidents: res.rows.map(mapIncidentRow),
        backend: "postgres-postgis",
      };
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  let items = [...store.incidents];
  if (lat !== undefined && lng !== undefined) {
    items = items.map((item) => ({
      ...item,
      distanceKm: haversineKm(lat, lng, item.lat, item.lng),
    }));
  }
  items.sort(
    (a, b) =>
      new Date(b.syncedAt).getTime() - new Date(a.syncedAt).getTime()
  );
  return { incidents: items, backend: "local-spatial-fallback" };
}

export async function createIncident(input: CreateSosInput): Promise<{
  incident: SosIncident;
  backend: StorageBackend;
  deduplicated: boolean;
}> {
  const id = `sos-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const clientCreatedAt = input.clientCreatedAt || now;
  const queuedOffline = Boolean(input.queuedOffline);

  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const insert = await pool.query(
        `INSERT INTO sos_incidents (
          id, client_id, reporter_name, contact_phone, emergency_type,
          severity, people_count, notes, image_data, voice_data, voice_duration_sec,
          victim_id, victim_height, victim_weight, emergency_contact_name,
          emergency_contact_phone, blood_group, medical_notes,
          lat, lng, status, queued_offline, client_created_at, synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'pending',$21,$22,NOW())
        ON CONFLICT (client_id) DO NOTHING
        RETURNING id, client_id, reporter_name, contact_phone, emergency_type,
                  severity, people_count, notes, image_data, voice_data, voice_duration_sec, victim_id, victim_height, victim_weight, emergency_contact_name, emergency_contact_phone, blood_group, medical_notes, lat, lng, status, assigned_unit,
                  queued_offline, client_created_at, synced_at`,
        [
          id,
          input.clientId,
          input.reporterName.trim(),
          input.contactPhone?.trim() ?? "",
          input.emergencyType,
          input.severity,
          Math.max(1, Number(input.peopleCount) || 1),
          input.notes?.trim() ?? "",
          input.imageData ?? null,
          input.voiceData ?? null,
          input.voiceDurationSec ?? null,
          input.victimId ?? null,
          input.victimHeight?.trim() || null,
          input.victimWeight?.trim() || null,
          input.emergencyContactName?.trim() || null,
          input.emergencyContactPhone?.trim() || null,
          input.bloodGroup?.trim() || null,
          input.medicalNotes?.trim() || null,
          input.lat,
          input.lng,
          queuedOffline,
          clientCreatedAt,
        ]
      );
      if (insert.rows.length > 0) {
        return {
          incident: mapIncidentRow(insert.rows[0]),
          backend: "postgres-postgis",
          deduplicated: false,
        };
      }

      const existing = await pool.query(
        `SELECT id, client_id, reporter_name, contact_phone, emergency_type,
                severity, people_count, notes, image_data, voice_data, voice_duration_sec, victim_id, victim_height, victim_weight, emergency_contact_name, emergency_contact_phone, blood_group, medical_notes, lat, lng, status, assigned_unit,
                queued_offline, client_created_at, synced_at
         FROM sos_incidents WHERE client_id = $1`,
        [input.clientId]
      );
      if (existing.rows.length > 0) {
        return {
          incident: mapIncidentRow(existing.rows[0]),
          backend: "postgres-postgis",
          deduplicated: true,
        };
      }
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const existing = store.incidents.find(
    (item) => item.clientId === input.clientId
  );
  if (existing) {
    return {
      incident: existing,
      backend: "local-spatial-fallback",
      deduplicated: true,
    };
  }

  const created: SosIncident = {
    id,
    clientId: input.clientId,
    reporterName: input.reporterName.trim(),
    contactPhone: input.contactPhone?.trim() ?? "",
    emergencyType: input.emergencyType,
    severity: input.severity,
    peopleCount: Math.max(1, Number(input.peopleCount) || 1),
    notes: input.notes?.trim() ?? "",
    imageData: input.imageData,
    voiceData: input.voiceData,
    voiceDurationSec: input.voiceDurationSec,
    victimId: input.victimId,
    victimHeight: input.victimHeight?.trim() || undefined,
    victimWeight: input.victimWeight?.trim() || undefined,
    emergencyContactName: input.emergencyContactName?.trim() || undefined,
    emergencyContactPhone: input.emergencyContactPhone?.trim() || undefined,
    bloodGroup: input.bloodGroup?.trim() || undefined,
    medicalNotes: input.medicalNotes?.trim() || undefined,
    lat: input.lat,
    lng: input.lng,
    status: "pending",
    queuedOffline,
    clientCreatedAt,
    syncedAt: now,
  };

  store.incidents.unshift(created);
  writeLocalStore(store);

  return {
    incident: created,
    backend: "local-spatial-fallback",
    deduplicated: false,
  };
}

export async function getIncidentById(id: string): Promise<SosIncident | null> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `SELECT id, client_id, reporter_name, contact_phone, emergency_type,
                severity, people_count, notes, image_data, voice_data, voice_duration_sec, victim_id, victim_height, victim_weight, emergency_contact_name, emergency_contact_phone, blood_group, medical_notes, lat, lng, status, assigned_unit,
                queued_offline, client_created_at, synced_at
         FROM sos_incidents WHERE id = $1`,
        [id]
      );
      return res.rows[0] ? mapIncidentRow(res.rows[0]) : null;
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  return store.incidents.find((item) => item.id === id) ?? null;
}

export async function updateIncidentStatus(
  id: string,
  status: IncidentStatus,
  assignedUnit?: string
): Promise<{ incident: SosIncident | null; backend: StorageBackend }> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `UPDATE sos_incidents
         SET status = $2,
             assigned_unit = COALESCE($3, assigned_unit)
         WHERE id = $1
         RETURNING id, client_id, reporter_name, contact_phone, emergency_type,
                   severity, people_count, notes, image_data, voice_data, voice_duration_sec, victim_id, victim_height, victim_weight, emergency_contact_name, emergency_contact_phone, blood_group, medical_notes, lat, lng, status, assigned_unit,
                   queued_offline, client_created_at, synced_at`,
        [id, status, assignedUnit ?? null]
      );
      return {
        incident: res.rows[0] ? mapIncidentRow(res.rows[0]) : null,
        backend: "postgres-postgis",
      };
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const idx = store.incidents.findIndex((item) => item.id === id);
  if (idx === -1) {
    return { incident: null, backend: "local-spatial-fallback" };
  }
  store.incidents[idx] = {
    ...store.incidents[idx],
    status,
    assignedUnit: assignedUnit ?? store.incidents[idx].assignedUnit,
  };
  writeLocalStore(store);
  return { incident: store.incidents[idx], backend: "local-spatial-fallback" };
}

export async function deleteRescuedIncident(id: string): Promise<{
  deleted: boolean;
  reason?: "not_found" | "not_rescued";
  backend: StorageBackend;
}> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const del = await pool.query(
        `DELETE FROM sos_incidents
         WHERE id = $1 AND status = 'rescued'
         RETURNING id`,
        [id]
      );
      if (del.rows.length > 0) {
        return { deleted: true, backend: "postgres-postgis" };
      }
      const existing = await pool.query(
        `SELECT status FROM sos_incidents WHERE id = $1`,
        [id]
      );
      return {
        deleted: false,
        reason: existing.rows.length === 0 ? "not_found" : "not_rescued",
        backend: "postgres-postgis",
      };
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const idx = store.incidents.findIndex((item) => item.id === id);
  if (idx === -1) {
    return {
      deleted: false,
      reason: "not_found",
      backend: "local-spatial-fallback",
    };
  }
  if (store.incidents[idx].status !== "rescued") {
    return {
      deleted: false,
      reason: "not_rescued",
      backend: "local-spatial-fallback",
    };
  }
  store.incidents.splice(idx, 1);
  writeLocalStore(store);
  return { deleted: true, backend: "local-spatial-fallback" };
}

function mapResponderRow(row: Record<string, unknown>): ResponderProfile {
  return {
    id: String(row.id),
    badgeCode: String(row.badge_code),
    fullName: String(row.full_name),
    unitName: String(row.unit_name),
    role: row.role as ResponderRole,
    status: row.status as ResponderUnitStatus,
    lat: Number(row.lat),
    lng: Number(row.lng),
    distanceKm:
      row.distance_km !== undefined ? Number(row.distance_km) : undefined,
  };
}

function stripPassword(r: StoredResponder): ResponderProfile {
  const { passwordHash: _ignored, ...profile } = r;
  return profile;
}

export async function authenticateResponder(
  badgeCode: string,
  password: string
): Promise<ResponderProfile | null> {
  const normalized = badgeCode.trim().toUpperCase();
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `SELECT id, badge_code, full_name, unit_name, role, password_hash, status, lat, lng
         FROM responders
         WHERE UPPER(badge_code) = $1`,
        [normalized]
      );
      const row = res.rows[0];
      if (!row) return null;
      if (!verifyPassword(password, String(row.password_hash))) return null;
      return mapResponderRow(row);
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const found = store.responders.find(
    (r) => r.badgeCode.toUpperCase() === normalized
  );
  if (!found || !verifyPassword(password, found.passwordHash)) return null;
  return stripPassword(found);
}

export async function getResponderById(
  id: string
): Promise<ResponderProfile | null> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `SELECT id, badge_code, full_name, unit_name, role, status, lat, lng
         FROM responders WHERE id = $1`,
        [id]
      );
      return res.rows[0] ? mapResponderRow(res.rows[0]) : null;
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const found = store.responders.find((r) => r.id === id);
  return found ? stripPassword(found) : null;
}

export async function registerResponder(input: {
  badgeCode: string;
  fullName: string;
  unitName: string;
  role: ResponderRole;
  password: string;
  lat?: number;
  lng?: number;
}): Promise<{ responder?: ResponderProfile; error?: string }> {
  const badge = input.badgeCode.trim().toUpperCase();
  const id = `resp-${crypto.randomUUID().slice(0, 8)}`;
  const passwordHash = hashPassword(input.password);
  const lat = Number.isFinite(input.lat) ? Number(input.lat) : 12.9716;
  const lng = Number.isFinite(input.lng) ? Number(input.lng) : 77.5946;

  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const existing = await pool.query(
        `SELECT id FROM responders WHERE UPPER(badge_code) = $1`,
        [badge]
      );
      if (existing.rows.length > 0) {
        return { error: `Badge code ${badge} is already registered.` };
      }
      const inserted = await pool.query(
        `INSERT INTO responders (
          id, badge_code, full_name, unit_name, role, password_hash, status, lat, lng
        ) VALUES ($1,$2,$3,$4,$5,$6,'available',$7,$8)
        RETURNING id, badge_code, full_name, unit_name, role, status, lat, lng`,
        [
          id,
          badge,
          input.fullName.trim(),
          input.unitName.trim(),
          input.role,
          passwordHash,
          lat,
          lng,
        ]
      );
      return { responder: mapResponderRow(inserted.rows[0]) };
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  if (store.responders.some((r) => r.badgeCode.toUpperCase() === badge)) {
    return { error: `Badge code ${badge} is already registered.` };
  }
  const created: StoredResponder = {
    id,
    badgeCode: badge,
    fullName: input.fullName.trim(),
    unitName: input.unitName.trim(),
    role: input.role,
    status: "available",
    lat,
    lng,
    passwordHash,
  };
  store.responders.push(created);
  writeLocalStore(store);
  return { responder: stripPassword(created) };
}

export async function listResponders(
  lat?: number,
  lng?: number
): Promise<{ responders: ResponderProfile[]; backend: StorageBackend }> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      if (lat !== undefined && lng !== undefined) {
        const res = await pool.query(
          `SELECT id, badge_code, full_name, unit_name, role, status, lat, lng,
                  ROUND(
                    (earth_distance(ll_to_earth($1, $2), ll_to_earth(lat, lng)) / 1000.0)::numeric,
                    2
                  ) AS distance_km
           FROM responders
           ORDER BY distance_km ASC`,
          [lat, lng]
        );
        return {
          responders: res.rows.map(mapResponderRow),
          backend: "postgres-postgis",
        };
      }
      const res = await pool.query(
        `SELECT id, badge_code, full_name, unit_name, role, status, lat, lng
         FROM responders
         ORDER BY badge_code ASC`
      );
      return {
        responders: res.rows.map(mapResponderRow),
        backend: "postgres-postgis",
      };
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  let profiles = store.responders.map(stripPassword);
  if (lat !== undefined && lng !== undefined) {
    profiles = profiles
      .map((r) => ({ ...r, distanceKm: haversineKm(lat, lng, r.lat, r.lng) }))
      .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0));
  }
  return { responders: profiles, backend: "local-spatial-fallback" };
}

export async function updateResponderLocation(
  responderId: string,
  lat: number,
  lng: number
): Promise<ResponderProfile | null> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `UPDATE responders
         SET lat = $2, lng = $3
         WHERE id = $1
         RETURNING id, badge_code, full_name, unit_name, role, status, lat, lng`,
        [responderId, lat, lng]
      );
      return res.rows[0] ? mapResponderRow(res.rows[0]) : null;
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const idx = store.responders.findIndex((r) => r.id === responderId);
  if (idx === -1) return null;
  store.responders[idx] = { ...store.responders[idx], lat, lng };
  writeLocalStore(store);
  return stripPassword(store.responders[idx]);
}

function mapVictimRow(row: Record<string, unknown>): VictimProfile {
  return {
    id: String(row.id),
    loginId: String(row.login_id),
    fullName: String(row.full_name),
    phone: String(row.phone ?? ""),
    height: String(row.height ?? ""),
    weight: String(row.weight ?? ""),
    emergencyContactName: String(row.emergency_contact_name ?? ""),
    emergencyContactPhone: String(row.emergency_contact_phone ?? ""),
    bloodGroup: String(row.blood_group ?? ""),
    medicalNotes: String(row.medical_notes ?? ""),
    updatedAt: new Date(String(row.updated_at ?? new Date().toISOString())).toISOString(),
  };
}

function stripVictimPassword(v: StoredVictim): VictimProfile {
  const { passwordHash: _ignored, ...profile } = v;
  return profile;
}

export async function registerVictim(
  input: VictimProfileUpdateInput & { loginId: string; password: string }
): Promise<{ victim?: VictimProfile; error?: string }> {
  const normalizedLogin = input.loginId.trim().toLowerCase();
  const id = `vic-${crypto.randomUUID().slice(0, 8)}`;
  const passwordHash = hashPassword(input.password);
  const now = new Date().toISOString();

  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const existing = await pool.query(
        `SELECT id FROM victims WHERE LOWER(login_id) = $1`,
        [normalizedLogin]
      );
      if (existing.rows.length > 0) {
        return { error: `An account for "${input.loginId.trim()}" already exists.` };
      }
      const inserted = await pool.query(
        `INSERT INTO victims (
          id, login_id, full_name, phone, height, weight,
          emergency_contact_name, emergency_contact_phone,
          blood_group, medical_notes, password_hash, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),NOW())
        RETURNING id, login_id, full_name, phone, height, weight,
                  emergency_contact_name, emergency_contact_phone,
                  blood_group, medical_notes, updated_at`,
        [
          id,
          normalizedLogin,
          input.fullName.trim(),
          input.phone?.trim() ?? "",
          input.height?.trim() ?? "",
          input.weight?.trim() ?? "",
          input.emergencyContactName?.trim() ?? "",
          input.emergencyContactPhone?.trim() ?? "",
          input.bloodGroup?.trim() ?? "",
          input.medicalNotes?.trim() ?? "",
          passwordHash,
        ]
      );
      return { victim: mapVictimRow(inserted.rows[0]) };
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  if (store.victims.some((v) => v.loginId.toLowerCase() === normalizedLogin)) {
    return { error: `An account for "${input.loginId.trim()}" already exists.` };
  }
  const created: StoredVictim = {
    id,
    loginId: normalizedLogin,
    fullName: input.fullName.trim(),
    phone: input.phone?.trim() ?? "",
    height: input.height?.trim() ?? "",
    weight: input.weight?.trim() ?? "",
    emergencyContactName: input.emergencyContactName?.trim() ?? "",
    emergencyContactPhone: input.emergencyContactPhone?.trim() ?? "",
    bloodGroup: input.bloodGroup?.trim() ?? "",
    medicalNotes: input.medicalNotes?.trim() ?? "",
    updatedAt: now,
    passwordHash,
  };
  store.victims.push(created);
  writeLocalStore(store);
  return { victim: stripVictimPassword(created) };
}

export async function authenticateVictim(
  loginId: string,
  password: string
): Promise<VictimProfile | null> {
  const normalized = loginId.trim().toLowerCase();
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `SELECT id, login_id, full_name, phone, height, weight,
                emergency_contact_name, emergency_contact_phone,
                blood_group, medical_notes, password_hash, updated_at
         FROM victims
         WHERE LOWER(login_id) = $1`,
        [normalized]
      );
      const row = res.rows[0];
      if (!row || !verifyPassword(password, String(row.password_hash))) {
        return null;
      }
      return mapVictimRow(row);
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const found = store.victims.find((v) => v.loginId.toLowerCase() === normalized);
  if (!found || !verifyPassword(password, found.passwordHash)) return null;
  return stripVictimPassword(found);
}

export async function getVictimById(id: string): Promise<VictimProfile | null> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `SELECT id, login_id, full_name, phone, height, weight,
                emergency_contact_name, emergency_contact_phone,
                blood_group, medical_notes, updated_at
         FROM victims WHERE id = $1`,
        [id]
      );
      return res.rows[0] ? mapVictimRow(res.rows[0]) : null;
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const found = store.victims.find((v) => v.id === id);
  return found ? stripVictimPassword(found) : null;
}

export async function updateVictimProfile(
  id: string,
  input: VictimProfileUpdateInput
): Promise<VictimProfile | null> {
  const pool = getPool();
  if (pool) {
    try {
      await ensureSchema(pool);
      const res = await pool.query(
        `UPDATE victims
         SET full_name = $2,
             phone = $3,
             height = $4,
             weight = $5,
             emergency_contact_name = $6,
             emergency_contact_phone = $7,
             blood_group = $8,
             medical_notes = $9,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, login_id, full_name, phone, height, weight,
                   emergency_contact_name, emergency_contact_phone,
                   blood_group, medical_notes, updated_at`,
        [
          id,
          input.fullName.trim(),
          input.phone?.trim() ?? "",
          input.height?.trim() ?? "",
          input.weight?.trim() ?? "",
          input.emergencyContactName?.trim() ?? "",
          input.emergencyContactPhone?.trim() ?? "",
          input.bloodGroup?.trim() ?? "",
          input.medicalNotes?.trim() ?? "",
        ]
      );
      return res.rows[0] ? mapVictimRow(res.rows[0]) : null;
    } catch {
      // Fall back to local store
    }
  }

  const store = readLocalStore();
  const idx = store.victims.findIndex((v) => v.id === id);
  if (idx === -1) return null;
  store.victims[idx] = {
    ...store.victims[idx],
    fullName: input.fullName.trim(),
    phone: input.phone?.trim() ?? "",
    height: input.height?.trim() ?? "",
    weight: input.weight?.trim() ?? "",
    emergencyContactName: input.emergencyContactName?.trim() ?? "",
    emergencyContactPhone: input.emergencyContactPhone?.trim() ?? "",
    bloodGroup: input.bloodGroup?.trim() ?? "",
    medicalNotes: input.medicalNotes?.trim() ?? "",
    updatedAt: new Date().toISOString(),
  };
  writeLocalStore(store);
  return stripVictimPassword(store.victims[idx]);
}
