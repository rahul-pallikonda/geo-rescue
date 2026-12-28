"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  HeartPulse,
  Lock,
  LogOut,
  Save,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { VictimProfile } from "@/lib/types";

interface VictimProfilePanelProps {
  victimProfile: VictimProfile | null;
  attachProfileToSos: boolean;
  isOffline: boolean;
  onToggleAttach: (attach: boolean) => void;
  onAuthSuccess: (profile: VictimProfile) => void;
  onProfileUpdated: (profile: VictimProfile) => void;
  onLogout: () => void;
  onOpenSos: () => void;
}

export default function VictimProfilePanel({
  victimProfile,
  attachProfileToSos,
  isOffline,
  onToggleAttach,
  onAuthSuccess,
  onProfileUpdated,
  onLogout,
}: VictimProfilePanelProps) {
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");

  const [fullName, setFullName] = useState(victimProfile?.fullName ?? "");
  const [phone, setPhone] = useState(victimProfile?.phone ?? "");
  const [height, setHeight] = useState(victimProfile?.height ?? "");
  const [weight, setWeight] = useState(victimProfile?.weight ?? "");
  const [bloodGroup, setBloodGroup] = useState(victimProfile?.bloodGroup ?? "");
  const [emergencyContactName, setEmergencyContactName] = useState(
    victimProfile?.emergencyContactName ?? ""
  );
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(
    victimProfile?.emergencyContactPhone ?? ""
  );
  const [medicalNotes, setMedicalNotes] = useState(
    victimProfile?.medicalNotes ?? ""
  );

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    tone: "success" | "warning";
  } | null>(null);

  useEffect(() => {
    if (victimProfile) {
      setFullName(victimProfile.fullName);
      setPhone(victimProfile.phone);
      setHeight(victimProfile.height);
      setWeight(victimProfile.weight);
      setBloodGroup(victimProfile.bloodGroup);
      setEmergencyContactName(victimProfile.emergencyContactName);
      setEmergencyContactPhone(victimProfile.emergencyContactPhone);
      setMedicalNotes(victimProfile.medicalNotes);
    }
  }, [victimProfile]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isOffline) {
      setFeedback({
        text: "Sign-in and registration require signal. You can still send an SOS right now without signing in.",
        tone: "warning",
      });
      return;
    }

    setFeedback(null);
    setSubmitting(true);
    try {
      const endpoint =
        authMode === "login" ? "/api/victim/login" : "/api/victim/register";
      const effectivePhone =
        phone.trim() || (!loginId.includes("@") ? loginId.trim() : "");
      const payload =
        authMode === "login"
          ? { loginId: loginId.trim(), password }
          : {
              loginId: loginId.trim(),
              password,
              fullName: fullName.trim(),
              phone: effectivePhone,
              height: height.trim(),
              weight: weight.trim(),
              bloodGroup: bloodGroup.trim(),
              emergencyContactName: emergencyContactName.trim(),
              emergencyContactPhone: emergencyContactPhone.trim(),
              medicalNotes: medicalNotes.trim(),
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const rawText = await res.text();
      let data: { victim?: VictimProfile; error?: string } = {};
      try {
        data = JSON.parse(rawText) as { victim?: VictimProfile; error?: string };
      } catch {
        setFeedback({
          text: `Sign-up API unavailable (HTTP ${res.status}). Restart the server if you recently updated the app.`,
          tone: "warning",
        });
        return;
      }
      if (!res.ok || !data.victim) {
        setFeedback({
          text: data.error ?? `Could not complete sign-up (HTTP ${res.status}).`,
          tone: "warning",
        });
        return;
      }
      setPassword("");
      setFeedback({
        text:
          authMode === "login"
            ? `Signed in as ${data.victim.fullName}. Your details will attach to SOS alerts.`
            : `Signed up as ${data.victim.fullName}! Your height, weight, and emergency contact are saved.`,
        tone: "success",
      });
      onAuthSuccess(data.victim);
    } catch {
      setFeedback({
        text: "Unable to reach the rescue server right now.",
        tone: "warning",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!victimProfile) return;
    if (isOffline) {
      setFeedback({
        text: "Restore signal to sync profile edits to the server.",
        tone: "warning",
      });
      return;
    }
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/victim/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: fullName.trim(),
          phone: phone.trim(),
          height: height.trim(),
          weight: weight.trim(),
          bloodGroup: bloodGroup.trim(),
          emergencyContactName: emergencyContactName.trim(),
          emergencyContactPhone: emergencyContactPhone.trim(),
          medicalNotes: medicalNotes.trim(),
        }),
      });
      const rawText = await res.text();
      let data: { victim?: VictimProfile; error?: string } = {};
      try {
        data = JSON.parse(rawText) as { victim?: VictimProfile; error?: string };
      } catch {
        setFeedback({
          text: `Profile API unavailable (HTTP ${res.status}).`,
          tone: "warning",
        });
        return;
      }
      if (res.status === 401) {
        onLogout();
        return;
      }
      if (!res.ok || !data.victim) {
        setFeedback({
          text: data.error ?? "Failed to update profile.",
          tone: "warning",
        });
        return;
      }
      onProfileUpdated(data.victim);
      setFeedback({
        text: "Personal & emergency contact details saved.",
        tone: "success",
      });
    } catch {
      setFeedback({
        text: "Could not save profile changes right now.",
        tone: "warning",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    try {
      await fetch("/api/victim/logout", { method: "POST" });
    } catch {
      // Ignore network errors when signing out locally
    }
    setFeedback(null);
    onLogout();
  }

  function renderPersonalDetailFields() {
    return (
      <>
        <div className="row-2">
          <div className="form-group">
            <label className="form-label" htmlFor="vic-full-name">
              Full Name *
            </label>
            <input
              id="vic-full-name"
              className="input"
              placeholder="e.g., Arjun Kumar"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="vic-phone">
              Your Phone Number
            </label>
            <input
              id="vic-phone"
              type="tel"
              className="input"
              placeholder="+91-98..."
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
        </div>

        <div className="row-2">
          <div className="form-group">
            <label className="form-label" htmlFor="vic-height">
              Height
            </label>
            <input
              id="vic-height"
              className="input"
              placeholder="e.g., 172 cm or 5'8&quot;"
              value={height}
              onChange={(e) => setHeight(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="vic-weight">
              Weight
            </label>
            <input
              id="vic-weight"
              className="input"
              placeholder="e.g., 68 kg"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
            />
          </div>
        </div>

        <div className="row-2">
          <div className="form-group">
            <label className="form-label" htmlFor="vic-ice-name">
              Emergency Contact Name
            </label>
            <input
              id="vic-ice-name"
              className="input"
              placeholder="e.g., Priya K. (Mother)"
              value={emergencyContactName}
              onChange={(e) => setEmergencyContactName(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="vic-ice-phone">
              Emergency Contact Number
            </label>
            <input
              id="vic-ice-phone"
              type="tel"
              className="input"
              placeholder="+91-98..."
              value={emergencyContactPhone}
              onChange={(e) => setEmergencyContactPhone(e.target.value)}
            />
          </div>
        </div>

        <div className="row-2">
          <div className="form-group">
            <label className="form-label" htmlFor="vic-blood">
              Blood Group (Optional)
            </label>
            <input
              id="vic-blood"
              className="input"
              placeholder="e.g., O+, B+"
              value={bloodGroup}
              onChange={(e) => setBloodGroup(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="vic-medical">
              Medical / Allergy Notes (Optional)
            </label>
            <input
              id="vic-medical"
              className="input"
              placeholder="e.g., Asthma, diabetic, penicillin allergy"
              value={medicalNotes}
              onChange={(e) => setMedicalNotes(e.target.value)}
            />
          </div>
        </div>
      </>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {feedback && (
        <div
          className={`banner ${feedback.tone === "success" ? "success" : ""}`}
          style={{ marginBottom: 0 }}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            className="btn"
            onClick={() => setFeedback(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {victimProfile ? (
        <section className="card">
          <div className="card-title">
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <UserCheck size={18} style={{ color: "#059669" }} />
              Signed in as {victimProfile.fullName}
            </span>
            <button
              type="button"
              className="btn"
              onClick={handleSignOut}
            >
              <LogOut size={15} />
              Sign Out
            </button>
          </div>

          <p className="muted" style={{ marginTop: 0 }}>
            Account ID: <strong>{victimProfile.loginId}</strong> · Cached
            locally for offline 0–1 bar SOS transmission.
          </p>

          <label
            className="resource-card"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              cursor: "pointer",
              marginBottom: 14,
            }}
          >
            <input
              type="checkbox"
              checked={attachProfileToSos}
              onChange={(e) => onToggleAttach(e.target.checked)}
              style={{ width: 18, height: 18, accentColor: "#10b981" }}
            />
            <div>
              <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>
                Auto-attach my personal &amp; emergency details to SOS alerts
              </div>
              <div className="muted">
                Shares your height, weight, emergency contact number, and
                medical notes with rescue responders.
              </div>
            </div>
          </label>

          <form onSubmit={handleSaveProfile}>
            {renderPersonalDetailFields()}
            <button
              type="submit"
              className="btn btn-success sos-submit"
              disabled={submitting}
            >
              <Save size={16} />
              {submitting ? "Saving Details..." : "Save Personal & Emergency Details"}
            </button>
          </form>
        </section>
      ) : (
        <section className="card" style={{ maxWidth: 680, width: "100%", margin: "0 auto" }}>
          <div className="card-title">
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <HeartPulse size={18} style={{ color: "#dc2626" }} />
              Victim Sign Up &amp; Rescue Profile
            </span>
          </div>

          <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
            <button
              type="button"
              className={`tab-btn ${authMode === "register" ? "active" : ""}`}
              style={{ flex: 1, justifyContent: "center" }}
              onClick={() => {
                setAuthMode("register");
                setFeedback(null);
              }}
            >
              <UserPlus size={15} />
              Sign Up
            </button>
            <button
              type="button"
              className={`tab-btn ${authMode === "login" ? "active" : ""}`}
              style={{ flex: 1, justifyContent: "center" }}
              onClick={() => {
                setAuthMode("login");
                setFeedback(null);
              }}
            >
              <Lock size={15} />
              Sign In
            </button>
          </div>

          <form onSubmit={handleAuthSubmit}>
            <div className="row-2">
              <div className="form-group">
                <label className="form-label" htmlFor="vic-login-id">
                  Phone Number or Email *
                </label>
                <input
                  id="vic-login-id"
                  className="input"
                  placeholder="e.g., +919876543210 or name@email.com"
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  required
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="vic-password">
                  Password *
                </label>
                <input
                  id="vic-password"
                  type="password"
                  minLength={6}
                  className="input"
                  placeholder={
                    authMode === "register" ? "Minimum 6 characters" : "Enter password"
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
            </div>

            {authMode === "register" && renderPersonalDetailFields()}

            <button
              type="submit"
              className="btn btn-success sos-submit"
              disabled={submitting}
            >
              <CheckCircle2 size={16} />
              {submitting
                ? "Please wait..."
                : authMode === "login"
                  ? "Sign In & Load My Details"
                  : "Sign Up & Save Details"}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
