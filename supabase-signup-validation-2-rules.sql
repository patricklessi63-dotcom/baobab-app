-- ============================================================================
-- Validation de l'inscription — 2/2 : le serveur refuse les informations incohérentes.
--
-- Constat : pays, province et ville étaient des textes libres (« Ottawa » accepté comme province) et seules les
-- règles de l'application protégeaient ces champs : un appel direct à l'API Supabase enregistrait n'importe quoi.
--
-- Ce que fait le déclencheur, pour les utilisateurs de l'application seulement (rôles authenticated / anon) :
--  - il contrôle uniquement les valeurs QUI CHANGENT : les comptes existants restent valides tels quels ;
--  - il refuse de terminer une inscription (onboarding_completed_at) sans prénom, date de naissance, pays
--    d'origine, province et ville cohérents ;
--  - il enregistre la graphie officielle des lieux et recalcule l'âge depuis la date de naissance.
-- L'éditeur SQL, les tâches planifiées et les fonctions Edge (service_role) ne sont pas concernés.
--
-- PRÉREQUIS : supabase-signup-validation-1-reference.sql exécuté juste avant, ET l'application à jour déployée
-- (les anciens formulaires à texte libre recevraient des refus). Additif, rejouable.
-- Retour arrière : supabase-signup-validation-rollback.sql.
-- ============================================================================

create or replace function public.validate_profile_signup()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  o public.profiles;          -- ancienne ligne ; entièrement vide à la création
  completing boolean;
  years int;
  prov_code text;
  official text;
  fld text;
  item text;
  entry jsonb;
  -- caractères refusés dans un nom : chiffres, ponctuation et symboles ASCII, caractères de contrôle, emojis
  forbidden constant text := '[0-9!"#$%&()*+,/:;<=>?@\[\\\]^_`{|}~[:cntrl:]]|[←-⯿\U0001F000-\U0001FAFF]';
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    o := old;
  end if;
  completing := new.onboarding_completed_at is not null and o.onboarding_completed_at is null;

  -- ---------- Prénom et nom ----------
  if new.name is distinct from o.name or completing then
    if new.name is distinct from o.name then
      new.name := btrim(regexp_replace(new.name, '\s+', ' ', 'g'));
    end if;
    if coalesce(btrim(new.name), '') = '' then
      if completing or coalesce(o.name, '') <> '' then
        raise exception 'VALIDATION_NAME: Le prénom est obligatoire.';
      end if;
    elsif new.name ~ '[0-9]' then
      raise exception 'VALIDATION_NAME: Le prénom ne doit pas contenir de chiffres.';
    elsif new.name ~ forbidden or new.name ~ '^[ ''’.\-]' then
      raise exception 'VALIDATION_NAME: Le prénom contient des caractères non autorisés.';
    end if;
  end if;

  if new.last_name is distinct from o.last_name and coalesce(btrim(new.last_name), '') <> '' then
    new.last_name := btrim(regexp_replace(new.last_name, '\s+', ' ', 'g'));
    if new.last_name ~ '[0-9]' then
      raise exception 'VALIDATION_LAST_NAME: Le nom ne doit pas contenir de chiffres.';
    elsif new.last_name ~ forbidden or new.last_name ~ '^[ ''’.\-]' then
      raise exception 'VALIDATION_LAST_NAME: Le nom contient des caractères non autorisés.';
    end if;
  end if;

  -- ---------- Date de naissance et âge ----------
  if new.birth_date is null then
    if completing or o.birth_date is not null then
      raise exception 'VALIDATION_BIRTH_DATE: La date de naissance est obligatoire.';
    end if;
    if new.age is distinct from o.age and new.age is not null and new.age not between 18 and 100 then
      raise exception 'VALIDATION_BIRTH_DATE: Vérifie ta date de naissance.';
    end if;
  elsif new.birth_date is distinct from o.birth_date or new.age is distinct from o.age or completing then
    years := extract(year from age(current_date, new.birth_date));
    if years < 18 then
      raise exception 'VALIDATION_BIRTH_DATE: Tu dois avoir au moins 18 ans pour utiliser Baobab.';
    elsif years > 100 then
      raise exception 'VALIDATION_BIRTH_DATE: Vérifie ta date de naissance.';
    end if;
    new.age := years;
  end if;

  -- ---------- Pays d'origine ----------
  if new.country is distinct from o.country or completing then
    if coalesce(btrim(new.country), '') = '' then
      if completing then
        raise exception 'VALIDATION_COUNTRY: Le pays d''origine est obligatoire.';
      end if;
    else
      select c.name into official from public.geo_countries c where c.name_key = public.geo_key(new.country) limit 1;
      if official is null then
        raise exception 'VALIDATION_COUNTRY: Choisis ton pays d''origine dans la liste.';
      end if;
      new.country := official;
    end if;
  end if;

  -- ---------- Province, puis ville de cette province ----------
  if new.province is distinct from o.province or new.city is distinct from o.city or completing then
    if completing and coalesce(btrim(new.province), '') = '' then
      raise exception 'VALIDATION_PROVINCE: La province est obligatoire.';
    end if;
    if completing and coalesce(btrim(new.city), '') = '' then
      raise exception 'VALIDATION_CITY: La ville est obligatoire.';
    end if;

    prov_code := null;
    if coalesce(btrim(new.province), '') <> '' then
      select p.code, p.name into prov_code, official from public.geo_provinces p
       where p.name_key = public.geo_key(new.province) or p.code = upper(btrim(new.province)) limit 1;
      if prov_code is null then
        raise exception 'VALIDATION_PROVINCE: « % » n''est pas une province. Sélectionne une province valide.', btrim(new.province);
      end if;
      new.province := official;
    end if;

    if coalesce(btrim(new.city), '') <> '' then
      if prov_code is null then
        raise exception 'VALIDATION_PROVINCE: Choisis d''abord une province valide.';
      end if;
      select g.name into official from public.geo_places g
       where g.province_code = prov_code and g.name_key = public.geo_key(new.city);
      if not found then
        raise exception 'VALIDATION_CITY: Cette ville ne correspond pas à la province sélectionnée.';
      end if;
      new.city := official;
    end if;
  end if;

  -- ---------- Parcours au Canada ----------
  if new.arrival_city is distinct from o.arrival_city and coalesce(btrim(new.arrival_city), '') <> '' then
    select g.name into official from public.geo_places g
     where g.name_key = public.geo_key(new.arrival_city) order by g.name limit 1;
    if not found then
      raise exception 'VALIDATION_ARRIVAL_CITY: La ville d''arrivée est introuvable au Canada.';
    end if;
    new.arrival_city := official;
  end if;

  if new.arrived_since is distinct from o.arrived_since and coalesce(btrim(new.arrived_since), '') <> ''
     and new.arrived_since !~* '^([0-9]{4}-(0[1-9]|1[0-2])|[0-9]{1,4} ?(mois|an|ans|année|années))$' then
    raise exception 'VALIDATION_ARRIVED_SINCE: La durée au Canada n''est pas valide.';
  end if;

  -- ---------- Choix à une seule réponse ----------
  foreach fld in array array['immigration_status', 'education_level', 'has_children', 'wants_children',
    'family_importance', 'career_goal', 'geographic_openness', 'personality_evening', 'personality_travel'] loop
    item := to_jsonb(new) ->> fld;
    if item is distinct from (to_jsonb(o) ->> fld) and coalesce(item, '') <> ''
       and not exists (select 1 from public.profile_allowed_values a where a.field = fld and a.value = item) then
      raise exception 'VALIDATION_CHOICE: Une réponse ne fait pas partie des choix proposés (%).', fld;
    end if;
  end loop;

  -- ---------- Choix multiples (liste « a, b, c ») : seuls les éléments ajoutés sont contrôlés ----------
  foreach fld in array array['usage_goals', 'looking_for', 'relationship_values', 'relationship_needs', 'interests'] loop
    if (to_jsonb(new) ->> fld) is distinct from (to_jsonb(o) ->> fld) then
      foreach item in array string_to_array(coalesce(to_jsonb(new) ->> fld, ''), ',') loop
        item := btrim(item);
        if item <> ''
           and not (item = any (select btrim(x) from unnest(string_to_array(coalesce(to_jsonb(o) ->> fld, ''), ',')) as x))
           and not exists (select 1 from public.profile_allowed_values a where a.field = fld and a.value = item) then
          raise exception 'VALIDATION_CHOICE: Une réponse ne fait pas partie des choix proposés (%).', fld;
        end if;
      end loop;
    end if;
  end loop;

  -- ---------- Langues : [{ "language": …, "level": … }] ----------
  if new.languages_detail is distinct from o.languages_detail and new.languages_detail is not null then
    if jsonb_typeof(new.languages_detail) <> 'array' then
      raise exception 'VALIDATION_LANGUAGE: La liste des langues n''est pas valide.';
    end if;
    for entry in select value from jsonb_array_elements(new.languages_detail) loop
      if not coalesce(o.languages_detail, '[]'::jsonb) @> jsonb_build_array(entry) and (
        not exists (select 1 from public.profile_allowed_values a where a.field = 'language' and a.value = entry ->> 'language')
        or not exists (select 1 from public.profile_allowed_values a where a.field = 'language_level' and a.value = entry ->> 'level')
      ) then
        raise exception 'VALIDATION_LANGUAGE: Une langue ou un niveau ne fait pas partie des choix proposés.';
      end if;
    end loop;
  end if;

  return new;
end;
$$;

revoke execute on function public.validate_profile_signup() from public, anon, authenticated;

drop trigger if exists trg_validate_profile_signup on public.profiles;
create trigger trg_validate_profile_signup
before insert or update on public.profiles
for each row execute function public.validate_profile_signup();

-- ----------------------------------------------------------------------------
-- Vérification (lecture seule, après exécution) :
-- select tgname from pg_trigger where tgrelid = 'public.profiles'::regclass and tgname = 'trg_validate_profile_signup';
-- select (select count(*) from geo_provinces) as provinces, (select count(*) from geo_places) as lieux,
--        (select count(*) from geo_countries) as pays;   -- attendu : 13, 32209, 250
-- ----------------------------------------------------------------------------
