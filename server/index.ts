import fs from "node:fs";
import path from "node:path";
import express from "express";
import {
  authenticateResponder,
  createIncident,
  deleteRescuedIncident,
  findNearbyResources,
  getResponderById,
  getStorageBackend,
  listIncidents,
  listResponders,
  registerResponder,
  updateIncidentStatus,
  updateResponderLocation,
} from "../src/lib/db";
import {
  CreateSosInput,
  EmergencyType,
  IncidentStatus,
  ResponderProfile,
  ResponderRole,
  Severity,
} from "../src/lib/types";
import {
  RESPONDER_COOKIE_NAME,
  createSessionToken,
  parseCookies,
  verifySessionToken,
} from "../src/lib/auth";
import { EMERGENCY_TARGET_ROLES } from "../src/lib/notifications";
import { isSafeAudioDataUrl } from "../src/lib/media";

function loadEnvLocal(): void {
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(process.cwd(), filename);
    if (!fs.existsSync(filePath)) continue;
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!(key in process.env)) {
        process.env[key] = value;
      }
    }
  }
}

loadEnvLocal();

const VALID_TYPES: EmergencyType[] = [
  "medical",
  "flood",
  "fire",
  "earthquake",
  "stranded",
  "other",
];
const VALID_SEVERITIES: Severity[] = ["critical", "high", "medium"];
const VALID_STATUSES: IncidentStatus[] = ["pending", "dispatched", "rescued"];
const VALID_ROLES: ResponderRole[] = [
  "coordinator",
  "paramedic",
  "flood_rescue",
  "fire_rescue",
  "ngo_relief",
];

function isSecureRequest(req: express.Request): boolean {
  return req.secure || req.headers["x-forwarded-proto"] === "https";
}

function setSessionCookie(
  req: express.Request,
  res: express.Response,
  responder: ResponderProfile
) {
  const token = createSessionToken(responder.id, responder.badgeCode);
  const secureFlag = isSecureRequest(req) ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${RESPONDER_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${24 * 60 * 60}${secureFlag}`
  );
}

function clearSessionCookie(req: express.Request, res: express.Response) {
  const secureFlag = isSecureRequest(req) ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${RESPONDER_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`
  );
}

async function getAuthenticatedResponder(
  req: express.Request
): Promise<ResponderProfile | null> {
  const cookies = parseCookies(req.headers.cookie);
  const payload = verifySessionToken(cookies[RESPONDER_COOKIE_NAME]);
  if (!payload) return null;
  return getResponderById(payload.responderId);
}

async function requireResponder(
  req: express.Request,
  res: express.Response
): Promise<ResponderProfile | null> {
  const responder = await getAuthenticatedResponder(req);
  if (!responder) {
    res.status(401).json({ error: "Responder authentication required." });
    return null;
  }
  return responder;
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "4mb" }));

  app.get("/api/health", async (_req, res) => {
    const status = await getStorageBackend();
    res.json({
      ok: true,
      ...status,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/resources/nearby", async (req, res) => {
    const lat = Number(req.query.lat ?? "12.9716");
    const lng = Number(req.query.lng ?? "77.5946");
    const radiusKm = Math.min(
      20_000,
      Math.max(1, Number(req.query.radiusKm ?? "25"))
    );
    const category = String(req.query.category ?? "all");

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      res.status(400).json({ error: "Invalid lat/lng coordinates." });
      return;
    }

    const data = await findNearbyResources(lat, lng, radiusKm, category);
    res.json(data);
  });

  app.get("/api/geocode", async (req, res) => {
    const query = String(req.query.q ?? "").trim();
    if (query.length < 2 || query.length > 120) {
      res.status(400).json({ error: "Search query must be 2–120 characters." });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(query)}`;
      const upstream = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "GeoRescue/0.2 (emergency-response-portal)",
        },
        signal: controller.signal,
      });
      if (!upstream.ok) {
        res.status(502).json({ results: [], error: "Location search service unavailable." });
        return;
      }
      const raw = (await upstream.json()) as Array<{
        display_name?: string;
        lat?: string;
        lon?: string;
      }>;
      const results = raw
        .map((item) => ({
          label: String(item.display_name ?? ""),
          lat: Number(item.lat),
          lng: Number(item.lon),
        }))
        .filter(
          (item) =>
            item.label.length > 0 &&
            Number.isFinite(item.lat) &&
            Number.isFinite(item.lng)
        );
      res.json({ results });
    } catch {
      res.status(502).json({ results: [], error: "Could not reach location search service." });
    } finally {
      clearTimeout(timer);
    }
  });

  app.post("/api/responder/login", async (req, res) => {
    const body = req.body as { badgeCode?: string; password?: string };
    if (!body?.badgeCode || !body?.password) {
      res.status(400).json({ error: "Badge code and password are required." });
      return;
    }
    const responder = await authenticateResponder(body.badgeCode, body.password);
    if (!responder) {
      res.status(401).json({ error: "Invalid responder badge code or password." });
      return;
    }
    setSessionCookie(req, res, responder);
    res.json({ responder });
  });

  app.post("/api/responder/register", async (req, res) => {
    const body = req.body as {
      badgeCode?: string;
      fullName?: string;
      unitName?: string;
      role?: ResponderRole;
      password?: string;
      lat?: number;
      lng?: number;
    };
    if (
      !body?.badgeCode?.trim() ||
      !body?.fullName?.trim() ||
      !body?.unitName?.trim() ||
      !body?.password ||
      body.password.length < 6
    ) {
      res.status(400).json({
        error:
          "Badge code, full name, unit name, and a password (min 6 chars) are required.",
      });
      return;
    }
    const role: ResponderRole = VALID_ROLES.includes(body.role as ResponderRole)
      ? (body.role as ResponderRole)
      : "coordinator";
    const result = await registerResponder({
      badgeCode: body.badgeCode,
      fullName: body.fullName,
      unitName: body.unitName,
      role,
      password: body.password,
      lat: body.lat,
      lng: body.lng,
    });
    if (result.error || !result.responder) {
      res.status(409).json({ error: result.error ?? "Could not register." });
      return;
    }
    setSessionCookie(req, res, result.responder);
    res.status(201).json({ responder: result.responder });
  });

  app.post("/api/responder/logout", (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get("/api/responder/me", async (req, res) => {
    const responder = await getAuthenticatedResponder(req);
    if (!responder) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({ authenticated: true, responder });
  });

  app.get("/api/responders", async (req, res) => {
    const auth = await requireResponder(req, res);
    if (!auth) return;
    const latParam = req.query.lat;
    const lngParam = req.query.lng;
    const lat = latParam !== undefined ? Number(latParam) : undefined;
    const lng = lngParam !== undefined ? Number(lngParam) : undefined;
    const data = await listResponders(
      lat !== undefined && Number.isFinite(lat) ? lat : undefined,
      lng !== undefined && Number.isFinite(lng) ? lng : undefined
    );
    res.json(data);
  });

  app.patch("/api/responder/location", async (req, res) => {
    const auth = await requireResponder(req, res);
    if (!auth) return;
    const body = req.body as { lat?: number; lng?: number };
    const lat = Number(body?.lat);
    const lng = Number(body?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      res.status(400).json({ error: "Valid lat and lng are required." });
      return;
    }
    const updated = await updateResponderLocation(auth.id, lat, lng);
    if (!updated) {
      res.status(404).json({ error: "Responder not found." });
      return;
    }
    res.json({ responder: updated });
  });

  app.get("/api/sos", async (req, res) => {
    const auth = await requireResponder(req, res);
    if (!auth) return;
    const latParam = req.query.lat;
    const lngParam = req.query.lng;
    const radiusKm = Number(req.query.radiusKm ?? "100");

    const lat = latParam !== undefined ? Number(latParam) : undefined;
    const lng = lngParam !== undefined ? Number(lngParam) : undefined;

    if (
      (lat !== undefined && !Number.isFinite(lat)) ||
      (lng !== undefined && !Number.isFinite(lng))
    ) {
      res.status(400).json({ error: "Invalid coordinate parameters." });
      return;
    }

    const result = await listIncidents(lat, lng, radiusKm);
    res.json(result);
  });

  app.post("/api/sos", async (req, res) => {
    const body = req.body as Partial<CreateSosInput>;
    if (
      !body?.clientId ||
      !body?.reporterName ||
      !Number.isFinite(Number(body.lat)) ||
      !Number.isFinite(Number(body.lng))
    ) {
      res.status(400).json({
        error:
          "Missing required fields: clientId, reporterName, lat, and lng are required.",
      });
      return;
    }

    const emergencyType: EmergencyType = VALID_TYPES.includes(
      body.emergencyType as EmergencyType
    )
      ? (body.emergencyType as EmergencyType)
      : "other";
    const severity: Severity = VALID_SEVERITIES.includes(
      body.severity as Severity
    )
      ? (body.severity as Severity)
      : "high";

    const imageData =
      typeof body.imageData === "string" &&
      body.imageData.startsWith("data:image/") &&
      body.imageData.length <= 1_500_000
        ? body.imageData
        : undefined;

    const voiceData = isSafeAudioDataUrl(body.voiceData)
      ? body.voiceData
      : undefined;

    const rawDuration = Number(body.voiceDurationSec);
    const voiceDurationSec =
      voiceData && Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.min(300, Math.max(1, Math.round(rawDuration)))
        : undefined;

    const created = await createIncident({
      clientId: String(body.clientId),
      reporterName: String(body.reporterName),
      contactPhone: body.contactPhone
        ? String(body.contactPhone).trim().slice(0, 40)
        : "",
      emergencyType,
      severity,
      peopleCount: Math.max(1, Number(body.peopleCount) || 1),
      notes: body.notes ? String(body.notes) : "",
      imageData,
      voiceData,
      voiceDurationSec,
      lat: Number(body.lat),
      lng: Number(body.lng),
      queuedOffline: Boolean(body.queuedOffline),
      clientCreatedAt: body.clientCreatedAt,
    });

    const nearby = await findNearbyResources(
      Number(body.lat),
      Number(body.lng),
      25
    );

    const targetRoles = EMERGENCY_TARGET_ROLES[emergencyType];
    const allUnits = await listResponders(Number(body.lat), Number(body.lng));
    const matchedUnit = allUnits.responders.find(
      (u) => targetRoles.includes(u.role) && u.status !== "off_duty"
    );

    res.status(created.deduplicated ? 200 : 201).json({
      ...created,
      nearestResources: nearby.resources.slice(0, 3),
      alertedRoles: targetRoles,
      alertedUnit: matchedUnit
        ? {
            unitName: matchedUnit.unitName,
            role: matchedUnit.role,
            distanceKm: matchedUnit.distanceKm,
          }
        : null,
    });
  });

  app.patch("/api/sos/:id", async (req, res) => {
    const auth = await requireResponder(req, res);
    if (!auth) return;
    const id = req.params.id;
    const body = req.body as {
      status?: IncidentStatus;
      assignedUnit?: string;
    };

    if (!body?.status || !VALID_STATUSES.includes(body.status)) {
      res.status(400).json({
        error: "status must be one of: pending, dispatched, rescued.",
      });
      return;
    }

    const updated = await updateIncidentStatus(
      id,
      body.status,
      body.assignedUnit ?? auth.unitName
    );
    if (!updated.incident) {
      res.status(404).json({ error: "Incident not found." });
      return;
    }

    res.json(updated);
  });

  app.delete("/api/sos/:id", async (req, res) => {
    const auth = await requireResponder(req, res);
    if (!auth) return;
    const id = req.params.id;
    const result = await deleteRescuedIncident(id);

    if (!result.deleted) {
      if (result.reason === "not_rescued") {
        res.status(409).json({
          error: "Only rescued incidents can be deleted.",
        });
        return;
      }
      res.status(404).json({ error: "Incident not found." });
      return;
    }

    res.json({ ok: true, id, backend: result.backend });
  });

  const isProd =
    process.argv.includes("--prod") || process.env.NODE_ENV === "production";
  if (isProd) {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT ?? "3005");
  const host =
    process.env.HOST ??
    (isProd || Boolean(process.env.PORT) || Boolean(process.env.RENDER)
      ? "0.0.0.0"
      : "127.0.0.1");
  app.listen(port, host, () => {
    console.log(`Geo Rescue running at http://${host}:${port}`);
    console.log(`  Victim SOS Site:     http://${host}:${port}/`);
    console.log(`  Responder Site:      http://${host}:${port}/responder`);
  });
}

startServer().catch((err) => {
  console.error(err);
  process.exit(1);
});
