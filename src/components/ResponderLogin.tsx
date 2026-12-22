import { useState } from "react";
import {
  Compass,
  KeyRound,
  Lock,
  MapPin,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { ResponderProfile, ResponderRole } from "@/lib/types";

interface ResponderLoginProps {
  onSuccess: (responder: ResponderProfile) => void;
}

const DEMO_ACCOUNTS = [
  { badge: "HYD-CMD1", label: "Telangana SDMA Command HQ (Secunderabad)" },
  { badge: "HYD-FIRE1", label: "Telangana Fire & Rescue Squad (Banjara Hills)" },
  { badge: "HYD-NGO1", label: "Deccan Relief NGO Unit (Madhapur)" },
  { badge: "HYD-MED1", label: "Hyderabad MedEvac Unit (Koti)" },
  { badge: "HYD-BOAT1", label: "Hussain Sagar Flood Boat Team" },
  { badge: "WGL-RES1", label: "Warangal Rapid Rescue Unit (Telangana)" },
  { badge: "RES-ALPHA", label: "Command HQ Alpha-1 (Bengaluru)" },
];

export default function ResponderLogin({ onSuccess }: ResponderLoginProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [badgeCode, setBadgeCode] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [unitName, setUnitName] = useState("");
  const [role, setRole] = useState<ResponderRole>("coordinator");
  const [baseLat, setBaseLat] = useState(17.385);
  const [baseLng, setBaseLng] = useState(78.4867);
  const [gpsNotice, setGpsNotice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function handleDetectUnitGps() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGpsNotice("Geolocation unsupported — enter coordinates manually");
      return;
    }
    setGpsNotice("Getting unit coordinates...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setBaseLat(Number(pos.coords.latitude.toFixed(6)));
        setBaseLng(Number(pos.coords.longitude.toFixed(6)));
        setGpsNotice("GPS coordinates captured");
      },
      () => setGpsNotice("GPS unavailable — enter coordinates manually"),
      { enableHighAccuracy: true, timeout: 6000 }
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const endpoint =
        mode === "login" ? "/api/responder/login" : "/api/responder/register";
      const payload =
        mode === "login"
          ? { badgeCode: badgeCode.trim(), password }
          : {
              badgeCode: badgeCode.trim(),
              fullName: fullName.trim(),
              unitName: unitName.trim(),
              role,
              password,
              lat: baseLat,
              lng: baseLng,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        responder?: ResponderProfile;
        error?: string;
      };

      if (!res.ok || !data.responder) {
        setError(data.error ?? "Authentication failed.");
        return;
      }

      onSuccess(data.responder);
    } catch {
      setError("Unable to reach the rescue dispatch server.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="app-shell"
      style={{
        alignItems: "center",
        justifyContent: "center",
        padding: "24px 16px",
      }}
    >
      <div className="card" style={{ width: "100%", maxWidth: 460 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div
            className="brand-icon"
            style={{
              background: "linear-gradient(135deg, #0284c7, #1d4ed8)",
              boxShadow: "0 0 20px rgba(56, 189, 248, 0.3)",
            }}
          >
            <Compass size={20} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: "1.15rem" }}>
              Geo Rescue — Responder Sign In
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              Authorized Rescue &amp; Control Room Access Only
            </p>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <button
            type="button"
            className={`tab-btn ${mode === "login" ? "active" : ""}`}
            style={{ flex: 1, justifyContent: "center" }}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            <Lock size={15} />
            Sign In
          </button>
          <button
            type="button"
            className={`tab-btn ${mode === "register" ? "active" : ""}`}
            style={{ flex: 1, justifyContent: "center" }}
            onClick={() => {
              setMode("register");
              setError(null);
            }}
          >
            <UserPlus size={15} />
            Register Unit
          </button>
        </div>

        {error && (
          <div
            className="banner"
            style={{
              borderColor: "rgba(239, 68, 68, 0.55)",
              background: "rgba(239, 68, 68, 0.14)",
              color: "#fecaca",
            }}
          >
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="badge-code">
              Responder Badge Code *
            </label>
            <input
              id="badge-code"
              className="input"
              placeholder="e.g., RES-ALPHA"
              value={badgeCode}
              onChange={(e) => setBadgeCode(e.target.value)}
              required
            />
          </div>

          {mode === "register" && (
            <>
              <div className="form-group">
                <label className="form-label" htmlFor="full-name">
                  Responder Full Name *
                </label>
                <input
                  id="full-name"
                  className="input"
                  placeholder="e.g., Officer Priya S."
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                />
              </div>

              <div className="row-2">
                <div className="form-group">
                  <label className="form-label" htmlFor="unit-name">
                    Rescue Unit Name *
                  </label>
                  <input
                    id="unit-name"
                    className="input"
                    placeholder="e.g., Rapid Unit Bravo-2"
                    value={unitName}
                    onChange={(e) => setUnitName(e.target.value)}
                    required
                  />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="responder-role">
                    Role
                  </label>
                  <select
                    id="responder-role"
                    className="select"
                    value={role}
                    onChange={(e) => setRole(e.target.value as ResponderRole)}
                  >
                    <option value="coordinator">Coordinator</option>
                    <option value="fire_rescue">Fire Rescue</option>
                    <option value="ngo_relief">NGO / Relief</option>
                    <option value="paramedic">Paramedic / Medical</option>
                    <option value="flood_rescue">Flood Rescue</option>
                  </select>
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
                    Unit Base Location {gpsNotice ? `(${gpsNotice})` : "*"}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                    onClick={handleDetectUnitGps}
                  >
                    <MapPin size={13} />
                    Use GPS
                  </button>
                </div>
                <div className="row-2">
                  <input
                    aria-label="Unit Base Latitude"
                    className="input"
                    type="number"
                    step="0.000001"
                    value={baseLat}
                    onChange={(e) => setBaseLat(Number(e.target.value))}
                    required
                  />
                  <input
                    aria-label="Unit Base Longitude"
                    className="input"
                    type="number"
                    step="0.000001"
                    value={baseLng}
                    onChange={(e) => setBaseLng(Number(e.target.value))}
                    required
                  />
                </div>
              </div>
            </>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="responder-password">
              Password *
            </label>
            <input
              id="responder-password"
              type="password"
              className="input"
              placeholder={
                mode === "register" ? "Minimum 6 characters" : "Enter password"
              }
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn btn-success sos-submit"
          >
            <KeyRound size={16} />
            {submitting
              ? "Verifying..."
              : mode === "login"
                ? "Sign In to Control Room"
                : "Register & Enter Control Room"}
          </button>
        </form>

        {mode === "login" && (
          <div
            className="resource-card"
            style={{ marginTop: 16, fontSize: "0.82rem" }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontWeight: 700,
                marginBottom: 6,
              }}
            >
              <ShieldCheck size={14} />
              Default Seeded Responder Accounts (password: <code>rescue123</code>)
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.badge}
                  type="button"
                  className="btn"
                  style={{ padding: "4px 9px", fontSize: "0.75rem" }}
                  title={acc.label}
                  onClick={() => {
                    setBadgeCode(acc.badge);
                    setPassword("rescue123");
                    setError(null);
                  }}
                >
                  {acc.badge}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
