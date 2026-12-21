import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
// Supplying the token directly skips the SDK's Supabase Auth client.
// Browser queries remain anonymous; SSO credentials are used only by the app API.
export const supabase = createClient(
  supabaseUrl,
  supabasePublishableKey,
  {
    accessToken: async () => supabasePublishableKey,
  }
);
