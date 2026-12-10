-- Retour arrière de supabase-signup-validation-1-reference.sql et -2-rules.sql. Ne supprime que les objets créés
-- par ces deux fichiers (aucune donnée de profil n'est modifiée).
begin;
drop trigger if exists trg_validate_profile_signup on public.profiles;
drop function if exists public.validate_profile_signup();
drop table if exists public.geo_places;
drop table if exists public.geo_provinces;
drop table if exists public.geo_countries;
drop table if exists public.profile_allowed_values;
drop function if exists public.geo_key(text);
commit;
