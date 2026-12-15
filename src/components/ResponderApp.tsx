import { useCallback, useEffect, useState } from "react";
import { ResponderProfile } from "@/lib/types";
import ResponderLogin from "./ResponderLogin";
import ResponderPortal from "./ResponderPortal";

export default function ResponderApp() {
  const [checking, setChecking] = useState(true);
  const [responder, setResponder] = useState<ResponderProfile | null>(null);

  useEffect(() => {
    let active = true;

    async function checkSession() {
      try {
        const res = await fetch("/api/responder/me");
        if (res.ok) {
          const data = (await res.json()) as { responder?: ResponderProfile };
          if (active && data.responder) {
            setResponder(data.responder);
            if (window.location.pathname === "/responder/login") {
              window.history.replaceState(null, "", "/responder");
            }
            return;
          }
        }
        if (active) {
          setResponder(null);
          if (window.location.pathname !== "/responder/login") {
            window.history.replaceState(null, "", "/responder/login");
          }
        }
      } catch {
        if (active) setResponder(null);
      } finally {
        if (active) setChecking(false);
      }
    }

    checkSession();
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = useCallback(async () => {
    await fetch("/api/responder/logout", { method: "POST" }).catch(() => {});
    setResponder(null);
    window.history.replaceState(null, "", "/responder/login");
  }, []);

  function handleLoginSuccess(profile: ResponderProfile) {
    setResponder(profile);
    window.history.replaceState(null, "", "/responder");
  }

  if (checking) {
    return (
      <div
        className="app-shell"
        style={{ alignItems: "center", justifyContent: "center" }}
      >
        <p className="muted">Verifying responder session...</p>
      </div>
    );
  }

  if (!responder) {
    return <ResponderLogin onSuccess={handleLoginSuccess} />;
  }

  return <ResponderPortal responder={responder} onLogout={handleLogout} />;
}
