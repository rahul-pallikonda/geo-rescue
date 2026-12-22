export interface EmergencyGuide {
  id: string;
  title: string;
  category: string;
  steps: string[];
}

export const EMERGENCY_HELPLINES = [
  { label: "National Emergency", number: "112", note: "Unified SOS (Police, Fire, Medical)" },
  { label: "Ambulance / Medical", number: "108", note: "24x7 Trauma & Emergency Medical" },
  { label: "Disaster Management", number: "1070 / 1077", note: "State & District Control Room" },
  { label: "Fire & Rescue", number: "101", note: "Fire, structural collapse & entrapment" },
];

export const OFFLINE_EMERGENCY_GUIDES: EmergencyGuide[] = [
  {
    id: "flood",
    title: "Flash Flood & Rising Water",
    category: "Flood",
    steps: [
      "Move immediately to higher ground or upper floors — never wait for instructions if water is rising.",
      "Do not walk or drive through moving floodwater (15 cm of fast water can sweep a person off their feet).",
      "Disconnect main electrical power if water approaches outlets, and avoid downed power lines.",
      "Send an SOS with your exact floor/roof details; Geo Rescue queues it locally even at 0–1 bar.",
    ],
  },
  {
    id: "earthquake",
    title: "Earthquake & Structural Collapse",
    category: "Earthquake",
    steps: [
      "Drop, Cover, and Hold On under a sturdy table or against an interior load-bearing wall away from glass.",
      "If trapped under debris, conserve oxygen: tap on pipes or walls rhythmically instead of shouting continuously.",
      "Cover your nose and mouth with cloth to filter dust, and keep your phone screen brightness low to save battery.",
      "Do not use elevators after shaking stops; watch for gas leaks before using any flame or sparks.",
    ],
  },
  {
    id: "medical",
    title: "Severe Bleeding & Medical Trauma",
    category: "Medical",
    steps: [
      "Apply firm, direct pressure on the wound using a clean cloth or sterile dressing.",
      "Do not remove soaked dressings — add another layer on top and maintain continuous pressure.",
      "Keep the injured person warm and flat unless there is difficulty breathing or a suspected neck injury.",
      "If unconscious but breathing, place gently in the recovery position on their side.",
    ],
  },
  {
    id: "fire",
    title: "Fire & Smoke Evacuation",
    category: "Fire",
    steps: [
      "Stay low to the floor where air is cooler and contains less toxic smoke.",
      "Check closed doors with the back of your hand before opening; if hot, seal gaps with wet cloth and use another exit.",
      "Never re-enter a burning building for belongings.",
      "If clothes catch fire: Stop, Drop, and Roll while covering your face.",
    ],
  },
];
