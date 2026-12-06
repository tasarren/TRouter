// Account selection strategies inside one provider (src/sse/services/auth.js).
export const ACCOUNT_STRATEGIES = [
  { value: "fill-first", label: "Fill first", title: "Use accounts in priority order" },
  { value: "round-robin", label: "Round robin", title: "Rotate accounts after N calls each" },
  { value: "reset-first", label: "Reset first", title: "Use first the account whose unused quota resets soonest (5h and weekly). Skips exhausted accounts." },
];
