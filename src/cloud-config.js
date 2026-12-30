// The Supabase project that holds online backups. Leave empty to turn the feature off.
// Both values are meant to be public: the rules in supabase/setup.sql protect the data. Never put a secret key here.
export const CLOUD_URL = process.env.CLOUD_URL || '';
export const CLOUD_KEY = process.env.CLOUD_KEY || '';
