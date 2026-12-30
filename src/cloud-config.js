// The Supabase project that holds online backups. Leave empty to turn the feature off.
// Both values are meant to be public: the rules in supabase/setup.sql protect the data. Never put a secret key here.
export const CLOUD_URL = process.env.CLOUD_URL || 'https://tyiatwbhjexdppexljbz.supabase.co';
export const CLOUD_KEY = process.env.CLOUD_KEY || 'sb_publishable_xeaQ3wYf5DH1GdQZM3F4_Q_CXBS5OQ6';
