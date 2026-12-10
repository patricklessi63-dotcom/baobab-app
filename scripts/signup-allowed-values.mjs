// Valeurs permises des champs à choix du profil, reprises de src/constants.js (source unique). Utilisé par le
// générateur SQL et par le test qui vérifie que la base accepte tout ce que l'application propose.
import {
  USAGE_GOAL_OPTIONS, LOOKING_FOR_OPTIONS, RELATIONSHIP_VALUES_OPTIONS, IMMIGRATION_STATUS_OPTIONS,
  EDUCATION_LEVELS, HAS_CHILDREN_OPTIONS, WANTS_CHILDREN_OPTIONS, FAMILY_IMPORTANCE_OPTIONS,
  CAREER_GOAL_OPTIONS, GEOGRAPHIC_OPENNESS_OPTIONS, PERSONALITY_EVENING_OPTIONS, PERSONALITY_TRAVEL_OPTIONS,
  RELATIONSHIP_NEEDS_OPTIONS, INTERESTS_OPTIONS, LANGUAGES_OPTIONS, LANGUAGE_LEVELS,
} from "../src/constants.js";

export const ALLOWED_VALUES = {
  usage_goals: USAGE_GOAL_OPTIONS,
  looking_for: LOOKING_FOR_OPTIONS,
  relationship_values: RELATIONSHIP_VALUES_OPTIONS,
  relationship_needs: RELATIONSHIP_NEEDS_OPTIONS,
  interests: INTERESTS_OPTIONS,
  immigration_status: IMMIGRATION_STATUS_OPTIONS,
  education_level: EDUCATION_LEVELS,
  has_children: HAS_CHILDREN_OPTIONS,
  wants_children: WANTS_CHILDREN_OPTIONS,
  family_importance: FAMILY_IMPORTANCE_OPTIONS,
  career_goal: CAREER_GOAL_OPTIONS,
  geographic_openness: GEOGRAPHIC_OPENNESS_OPTIONS,
  personality_evening: PERSONALITY_EVENING_OPTIONS,
  personality_travel: PERSONALITY_TRAVEL_OPTIONS,
  language: LANGUAGES_OPTIONS,
  language_level: LANGUAGE_LEVELS,
};
