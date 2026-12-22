import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "leaflet/dist/leaflet.css";
import "./app/globals.css";
import VictimPortal from "./components/VictimPortal";
import ResponderApp from "./components/ResponderApp";

const isResponderSite = window.location.pathname.startsWith("/responder");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isResponderSite ? <ResponderApp /> : <VictimPortal />}
  </StrictMode>
);
