// Build-time configuration from .env (locally) or repository secrets (CI).
// Vite inlines import.meta.env.VITE_* at build time; missing keys become ''/undefined.

export const TBA_BASE   = 'https://www.thebluealliance.com/api/v3';
export const TBA_KEY    = import.meta.env.VITE_TBA_KEY;
export const NEXUS_KEY  = import.meta.env.VITE_NEXUS_KEY || '';
export const YT_KEY     = import.meta.env.VITE_YOUTUBE_KEY || '';
