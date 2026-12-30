-- Geo Rescue PostgreSQL Spatial Schema
-- Uses built-in cube + earthdistance contrib extensions with GiST spatial indexes
-- (ll_to_earth / earth_box / earth_distance); does not require PostGIS.

CREATE EXTENSION IF NOT EXISTS cube;
CREATE EXTENSION IF NOT EXISTS earthdistance;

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

-- GiST spatial index (R-tree structure in PostgreSQL)
CREATE INDEX IF NOT EXISTS idx_rescue_resources_earth_gist
  ON rescue_resources USING GIST (ll_to_earth(lat, lng));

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

ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS image_data TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS voice_data TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS voice_duration_sec INTEGER;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS victim_id TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS victim_height TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS victim_weight TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS blood_group TEXT;
ALTER TABLE sos_incidents ADD COLUMN IF NOT EXISTS medical_notes TEXT;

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

-- GiST spatial index for fast nearby incident lookup
CREATE INDEX IF NOT EXISTS idx_sos_incidents_earth_gist
  ON sos_incidents USING GIST (ll_to_earth(lat, lng));

CREATE INDEX IF NOT EXISTS idx_sos_incidents_status
  ON sos_incidents (status, synced_at DESC);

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

ALTER TABLE responders DROP CONSTRAINT IF EXISTS responders_role_check;
ALTER TABLE responders ADD CONSTRAINT responders_role_check
  CHECK (role IN ('coordinator', 'paramedic', 'flood_rescue', 'fire_rescue', 'ngo_relief'));

-- GiST spatial index to find nearest available responder units
CREATE INDEX IF NOT EXISTS idx_responders_earth_gist
  ON responders USING GIST (ll_to_earth(lat, lng));

INSERT INTO rescue_resources (id, name, category, address, phone, capacity, available_spots, status, lat, lng)
VALUES
  ('res-1', 'Central Disaster Relief Shelter', 'shelter', 'Sector 4 Civic Center, Main Relief Road', '+91-112-4001', 350, 142, 'open', 12.9716, 77.5946),
  ('res-2', 'St. Jude Emergency Trauma Hospital', 'hospital', '18 Health Corridor, East Wing', '+91-108-2210', 120, 28, 'open', 12.9784, 77.6408),
  ('res-3', 'Metro Fire & Rapid Rescue Station', 'fire_station', 'West Ring Junction, Gate 2', '+91-101-7780', 45, 18, 'open', 12.9592, 77.5712),
  ('res-4', 'North District Evacuation Hub', 'rescue_hub', 'Highland Grounds, North Avenue', '+91-1070-991', 500, 310, 'open', 12.9985, 77.5920),
  ('res-5', 'South Riverbank Community Shelter', 'shelter', 'Riverside School Campus, Block B', '+91-1077-554', 220, 40, 'limited', 12.9352, 77.6245),
  ('res-6', 'City General Emergency Care', 'hospital', 'South Ring Medical Plaza', '+91-108-8844', 160, 12, 'limited', 12.9445, 77.5810),
  ('hyd-res-1', 'NIMS Emergency Trauma Hospital', 'hospital', 'Panjagutta, Hyderabad, Telangana', '+91-40-23489000', 220, 46, 'open', 17.4215, 78.4547),
  ('hyd-res-2', 'GHMC Central Disaster Relief Shelter', 'shelter', 'Khairatabad Civic Grounds, Hyderabad, Telangana', '+91-40-21111111', 450, 215, 'open', 17.4106, 78.4608),
  ('hyd-res-3', 'Telangana State Fire & Rescue Station', 'fire_station', 'Abids / Nampally Road, Hyderabad, Telangana', '101', 60, 24, 'open', 17.3916, 78.4712),
  ('hyd-res-4', 'Gachibowli Stadium Evacuation Hub', 'rescue_hub', 'Gachibowli, Hyderabad, Telangana', '1070', 700, 420, 'open', 17.4435, 78.3498),
  ('hyd-res-5', 'Uppal Community Flood Shelter', 'shelter', 'Uppal Ring Road, Hyderabad, Telangana', '1077', 280, 95, 'open', 17.4058, 78.5591),
  ('hyd-res-6', 'Jubilee Hills Emergency Medical Center', 'hospital', 'Jubilee Hills Road No. 36, Hyderabad, Telangana', '108', 180, 34, 'open', 17.4165, 78.4126)
ON CONFLICT (id) DO NOTHING;
