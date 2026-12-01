-- Indian dishes only.
--
-- The app now focuses on Indian food. The general (shared) dishes and recipes
-- from other cuisines are hidden, not deleted: one UPDATE brings them back.
-- A family's own dishes and recipes are never hidden, whatever their cuisine:
-- if a family cooks pasta, it stays theirs. Past meals logged with a hidden
-- dish keep their name and calories as saved. Safe to run more than once.

ALTER TABLE public.food_items ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;
ALTER TABLE public.recipes    ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;

UPDATE public.food_items SET archived = true
 WHERE kutumbh_id IS NULL AND cuisine IN ('asian', 'middle_eastern', 'african', 'european', 'latin_american');
UPDATE public.recipes SET archived = true
 WHERE kutumbh_id IS NULL AND cuisine IN ('asian', 'middle_eastern', 'african', 'european', 'latin_american');

-- Hidden shared rows are not shown to anyone; a family's own rows are untouched
DROP POLICY IF EXISTS food_items_select ON public.food_items;
CREATE POLICY food_items_select ON public.food_items FOR SELECT
  USING (
    (SELECT auth.role()) = 'authenticated'
    AND ((kutumbh_id IS NULL AND NOT archived) OR kutumbh_id IN (SELECT public.my_kutumbh_ids()))
  );

DROP POLICY IF EXISTS recipes_select ON public.recipes;
CREATE POLICY recipes_select ON public.recipes FOR SELECT
  USING (
    (kutumbh_id IS NULL AND NOT archived)
    OR (kutumbh_id IN (SELECT public.my_kutumbh_ids()) AND status = 'published')
    OR created_by = (SELECT auth.uid())
    OR kutumbh_id IN (SELECT public.my_prime_kutumbh_ids())
  );

-- To bring the world dishes back:
--   UPDATE public.food_items SET archived = false WHERE kutumbh_id IS NULL;
--   UPDATE public.recipes    SET archived = false WHERE kutumbh_id IS NULL;
