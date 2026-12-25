// Public sub-path when served behind a reverse proxy (e.g. "/timetime");
// empty string at the site root. Vite's BASE_URL comes from `base` in
// vite.config.ts, which TIMETIME_BASE_PATH sets at build time.
export const BASE_PATH = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");
