-- Run manually in Supabase SQL Editor. Replace the ID with the intended admin's profile ID.
-- An empty result means there was no matching active admin. Rejoin the world after granting.
INSERT INTO public.triberush_admin_grants (player_id, grant_key, granted_by)
SELECT id, 'sky_walk', 'owner_sql'
FROM public.triberush_profiles
WHERE id = 'YOUR_ADMIN_PLAYER_ID' AND is_admin AND NOT is_banned
ON CONFLICT (player_id, grant_key) DO UPDATE
SET granted_at = NOW(), granted_by = EXCLUDED.granted_by, expires_at = NULL
RETURNING player_id, grant_key;

-- Revoke separately. Active flights revalidate periodically.
-- DELETE FROM public.triberush_admin_grants WHERE player_id = 'YOUR_ADMIN_PLAYER_ID' AND grant_key = 'sky_walk';
