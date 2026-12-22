// Public by design: the publishable key only reaches rows that RLS allows,
// and the module keys only verify signatures.
export const SUPABASE_URL = process.env.PLENUM_TEAM_URL || 'https://api.plenum.sh';
export const SUPABASE_KEY = process.env.PLENUM_TEAM_KEY || 'sb_publishable_8NWTeNl_VKaXrmRIphK90A_agkCrReD';

/** Host API major the loader speaks. A module built for another major is refused. */
export const API_MAJOR = 1;

/** Ed25519 keys allowed to sign the Plenum Team module. A list, so the key can be rotated. */
export const MODULE_KEYS = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA58OnBeCKxdZ5A4rMKYUmXoi4+TV0DGVgC5SMNoTuMfE=
-----END PUBLIC KEY-----`,
];

/** Lowest module version this build accepts, even on a fresh install. Raise when shipping a fix. */
export const MIN_MODULE_VERSION = 1;
