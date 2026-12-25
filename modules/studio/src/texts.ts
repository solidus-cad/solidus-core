import { defineTexts } from "@app/i18n.ts";

/** Texts of the film studio: plugin-specific dictionary, translations in `locales/` (see `defineTexts`). */
const dict = {
  "studio.tool": { fr: "Studio", en: "Studio" },
  "studio.group": { fr: "Film", en: "Film" },
  "studio.hint": { fr: "Tourner un film de présentation de la conception à partir d'une recette (.cyfilm)", en: "Shoot a showcase film of the design from a recipe (.cyfilm)" },
  "studio.title": { fr: "Studio de films", en: "Film studio" },
  "studio.close": { fr: "Fermer le studio", en: "Close the studio" },
  "studio.open": { fr: "Ouvrir…", en: "Open…" },
  "studio.saveRecipe": { fr: "Enregistrer la recette", en: "Save recipe" },
  "studio.example": { fr: "Exemple", en: "Example" },
  "studio.recipe": { fr: "Recette", en: "Recipe" },
  "studio.recipeHint": { fr: "JSON au format cadycam.film : chaque étape lance un outil de conception, bouge la caméra, affiche un texte…", en: "JSON in the cadycam.film format: each step runs a design tool, moves the camera, shows a text…" },
  "studio.format": { fr: "Format", en: "Format" },
  "studio.fromRecipe": { fr: "Celui de la recette", en: "As in the recipe" },
  "studio.vertical": { fr: "Vertical 1080 × 1920", en: "Vertical 1080 × 1920" },
  "studio.landscape": { fr: "Paysage 1920 × 1080", en: "Landscape 1920 × 1080" },
  "studio.square": { fr: "Carré 1080 × 1080", en: "Square 1080 × 1080" },
  "studio.preview": { fr: "Aperçu", en: "Preview" },
  "studio.record": { fr: "Enregistrer la vidéo", en: "Record video" },
  "studio.cancel": { fr: "Annuler", en: "Cancel" },
  "studio.saveVideo": { fr: "Enregistrer la vidéo…", en: "Save video…" },
  "studio.valid": { fr: "Recette valide", en: "Valid recipe" },
  "studio.step": { fr: "Étape", en: "Step" },
  "studio.header": { fr: "En-tête", en: "Header" },
  "studio.duration": { fr: "Durée", en: "Duration" },
  "studio.warnings": { fr: "Avertissements", en: "Warnings" },
  "studio.playing": { fr: "Aperçu en cours", en: "Previewing" },
  "studio.recording": { fr: "Enregistrement", en: "Recording" },
  "studio.mb": { fr: "Mo", en: "MB" },
  "studio.done": { fr: "Vidéo prête", en: "Video ready" },
  "studio.cancelled": { fr: "Film annulé.", en: "Film cancelled." },
  "studio.failed": { fr: "Le film s'est arrêté", en: "The film stopped" },
  "studio.noEncoder": { fr: "Ce navigateur ne sait pas encoder de vidéo (WebCodecs indisponible).", en: "This browser cannot encode video (WebCodecs unavailable)." },
  "studio.noTools": { fr: "Sans le module IA, seules les étapes du studio (caméra, textes, affichage) sont jouées ; les étapes « tool » échouent.", en: "Without the AI module, only the studio steps (camera, texts, display) play; \"tool\" steps fail." },
  "studio.busy": { fr: "Un film est déjà en cours.", en: "A film is already running." },
  "studio.docs": { fr: "Une recette décrit le film étape par étape ; le Studio la joue dans la vue 3D et l'encode hors ligne (MP4 H.264, sinon WebM).", en: "A recipe describes the film step by step; the Studio plays it in the 3D view and encodes it offline (MP4 H.264, otherwise WebM)." },
} as const;

const own = defineTexts("studio", dict, import.meta.glob<Record<string, string>>("./locales/*.json", { import: "default" }));

export type StudioKey = keyof typeof dict;

export const st = (key: StudioKey): string => own(key);
