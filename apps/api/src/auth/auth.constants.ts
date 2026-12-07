export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_DAYS = 30;
// Several tabs refreshing at the same moment: a token replaced less than this long ago may still be used once more.
export const REFRESH_REUSE_GRACE_SECONDS = 30;
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;
export const MIN_PASSWORD_LENGTH = 10;
export const TEMP_PASSWORD_TTL_DAYS = 7;
export const CHALLENGE_TTL_SECONDS = 5 * 60; // time to type the two-factor code
export const SETUP_CHALLENGE_TTL_SECONDS = 15 * 60; // a new partner's first login: time to install the app, scan the QR code and type a code
export const REFRESH_COOKIE = 'fikra_rt';
