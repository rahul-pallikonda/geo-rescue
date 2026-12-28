import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SECRET_FILE = path.join(process.cwd(), ".geo-rescue-secret");
export const RESPONDER_COOKIE_NAME = "geo_rescue_responder";
export const VICTIM_COOKIE_NAME = "geo_rescue_victim";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const VICTIM_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

let cachedSecret: string | null = null;

function getSessionSecret(): string {
  const fromEnv = process.env.RESPONDER_SESSION_SECRET?.trim();
  if (fromEnv) return fromEnv;
  if (cachedSecret) return cachedSecret;

  try {
    if (fs.existsSync(SECRET_FILE)) {
      const existing = fs.readFileSync(SECRET_FILE, "utf8").trim();
      if (existing.length >= 32) {
        cachedSecret = existing;
        return cachedSecret;
      }
    }
    const generated = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(SECRET_FILE, generated, "utf8");
    cachedSecret = generated;
    return cachedSecret;
  } catch {
    cachedSecret = crypto.randomBytes(32).toString("hex");
    return cachedSecret;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, "hex");
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export interface SessionPayload {
  responderId: string;
  badgeCode: string;
  exp: number;
}

export interface VictimSessionPayload {
  victimId: string;
  loginId: string;
  exp: number;
}

function signTokenPayload(payload: object): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyTokenPayload<T extends { exp?: number }>(
  token: string | undefined
): T | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encoded)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as T;
    if (typeof parsed.exp !== "number" || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createSessionToken(responderId: string, badgeCode: string): string {
  return signTokenPayload({
    responderId,
    badgeCode,
    exp: Date.now() + SESSION_TTL_MS,
  });
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
  const parsed = verifyTokenPayload<Partial<SessionPayload>>(token);
  if (!parsed?.responderId || !parsed.badgeCode || typeof parsed.exp !== "number") {
    return null;
  }
  return {
    responderId: parsed.responderId,
    badgeCode: parsed.badgeCode,
    exp: parsed.exp,
  };
}

export function createVictimSessionToken(victimId: string, loginId: string): string {
  return signTokenPayload({
    victimId,
    loginId,
    exp: Date.now() + VICTIM_SESSION_TTL_MS,
  });
}

export function verifyVictimSessionToken(
  token: string | undefined
): VictimSessionPayload | null {
  const parsed = verifyTokenPayload<Partial<VictimSessionPayload>>(token);
  if (!parsed?.victimId || !parsed.loginId || typeof parsed.exp !== "number") {
    return null;
  }
  return {
    victimId: parsed.victimId,
    loginId: parsed.loginId,
    exp: parsed.exp,
  };
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}
