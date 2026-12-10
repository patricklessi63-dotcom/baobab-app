import React from "react";
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { PrivacyPolicyContent, TermsOfServiceContent, LAST_UPDATE, RETENTION } from "./legalContent";
import ContactInfo from "./components/ContactInfo";

const read = (f) => readFileSync(join(process.cwd(), f), "utf8");

describe("textes légaux — exactitude vis-à-vis du code", () => {
  it("la date « Dernière mise à jour » est une date française valide et s'affiche sur les deux textes", () => {
    expect(LAST_UPDATE).toMatch(/^\d{1,2}(er)? (janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre) \d{4}$/);
    const { unmount } = render(<PrivacyPolicyContent />);
    expect(screen.getByText(`Dernière mise à jour : ${LAST_UPDATE}`)).toBeInTheDocument();
    unmount();
    render(<TermsOfServiceContent />);
    expect(screen.getByText(`Dernière mise à jour : ${LAST_UPDATE}`)).toBeInTheDocument();
  });

  it("les durées annoncées sont celles du code et du SQL", () => {
    expect(read("supabase-stories-expiration.sql")).toContain(`interval '${RETENTION.storiesHours} hours'`);
    expect(read("supabase-cleanup-old-notifications.sql")).toContain(`interval '${RETENTION.notificationsDays} days'`);
    expect(read("supabase-client-errors.sql")).toContain(`interval '${RETENTION.clientErrorsDays} days'`);
    expect(read("src/components/AccountDeletionBanner.jsx")).toContain(`GRACE_HOURS = ${RETENTION.deletionGraceHours}`);
    expect(read("supabase/functions/process-scheduled-deletions/index.ts")).toContain(`Date.now() - ${RETENTION.deletionGraceHours} * 60 * 60 * 1000`);
  });

  it("la politique de confidentialité décrit les données réellement collectées et les prestataires", () => {
    render(<PrivacyPolicyContent />);
    const text = document.body.textContent;
    for (const word of ["Localisation approximative", "jeton de notification", "messages vocaux", "Stripe", "Anthropic", "Supabase", "Vercel", "Firebase Cloud Messaging", "Apple Push Notification service", "rapports d'erreurs techniques", "carnet d'adresses"]) {
      expect(text).toContain(word);
    }
    expect(text).toContain(`${RETENTION.storiesHours} heures`);
    expect(text).toContain(`${RETENTION.notificationsDays} jours`);
  });

  it("les conditions contiennent la tolérance zéro, le signalement/blocage et le chemin de suppression", () => {
    render(<TermsOfServiceContent />);
    const text = document.body.textContent;
    expect(text).toContain("tolérance zéro");
    expect(text).toContain("Signaler");
    expect(text).toContain("bloquer un membre");
    expect(text).toContain("Supprimer mon compte");
    // Aucun engagement chiffré de délai de modération : « vise », « sans que ce délai constitue un engagement ».
    expect(text).toContain("sans que ce délai constitue un engagement");
  });

  it("aucune promesse non fondée : pas de chiffrement de bout en bout, pas de mot de passe « chiffré », pas de marqueur à valider", () => {
    const { unmount } = render(<PrivacyPolicyContent />);
    const privacy = document.body.textContent;
    unmount();
    render(<TermsOfServiceContent />);
    const text = privacy + document.body.textContent;
    expect(text).not.toMatch(/bout en bout|end-to-end|E2E/i);
    expect(text).not.toMatch(/À VALIDER|\bundefined\b|\bnull\b|\[object/);
    // Les messages sont lisibles côté serveur (RLS, modération) : seul le hachage des mots de passe est annoncé.
    expect(text).toContain("hachage des mots de passe");
    expect(text).not.toMatch(/stocké de façon chiffrée|chiffrement des mots de passe/);
    // Aucune localisation d'hébergement affirmée sans preuve.
    expect(text).not.toMatch(/hébergé(e|es|s)? (au|en|aux) /i);
  });

  it("le chemin des suggestions IA décrit l'écran réel (Réglages → Confidentialité des champs → Suggestions IA)", () => {
    render(<PrivacyPolicyContent />);
    expect(document.body.textContent).toContain("Réglages → Confidentialité des champs → Suggestions IA");
    expect(read("src/components/AppModals.jsx")).toContain("Confidentialité des champs");
    expect(read("src/components/PrivacyFieldsModal.jsx")).toContain("Suggestions IA");
  });

  it("les titres de section sont des h2 (h1 de la page, puis h2 : pas de saut de niveau)", () => {
    render(<PrivacyPolicyContent />);
    expect(screen.getByRole("heading", { level: 2, name: "1. Qui nous sommes" })).toBeInTheDocument();
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
  });

  it("sans adresse configurée : aucune adresse inventée, renvoi vers le formulaire de signalement de l'application", () => {
    render(<ContactInfo email="" />);
    expect(screen.getByTestId("contact-info").textContent).toContain("formulaire de signalement dans l'application");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("avec une adresse et sans objet : lien mailto simple vers CETTE adresse", () => {
    render(<ContactInfo email="aide@example.org" />);
    expect(screen.getByRole("link", { name: "aide@example.org" }).getAttribute("href")).toBe("mailto:aide@example.org");
  });

  it("avec une adresse configurée : lien mailto", () => {
    render(<ContactInfo email="aide@example.org" subject="Baobab — test" />);
    const link = screen.getByRole("link", { name: "aide@example.org" });
    expect(link.getAttribute("href")).toBe("mailto:aide@example.org?subject=Baobab%20%E2%80%94%20test");
  });
});

describe("textes légaux — modération automatique (SQL-31)", () => {
  const sql = read("supabase-moderation-text.sql");

  it("les chiffres annoncés sont ceux du SQL (fenêtre, échelle, extrait, anti-répétition)", () => {
    expect(sql).toContain("window_days int not null default 365");
    expect(sql).toContain("warnings_before_suspension int not null default 4");
    expect(sql).toContain("suspension_hours int not null default 24");
    expect(sql).toContain("suspensions_before_ban int not null default 3");
    expect(sql).toContain("char_length(excerpt) <= 200");
    expect(sql).toContain("interval '10 minutes'");
  });

  it("la confidentialité décrit le filtre, ce qui est conservé et le recours ; aucun repère à remplir", () => {
    const { container } = render(<PrivacyPolicyContent />);
    const text = container.textContent;
    expect(text).toContain("12. Modération automatique des textes");
    expect(text).toContain("Pour un message privé, nous ne conservons ni le texte ni d'extrait");
    expect(text).toContain("la quinzième le bannissement");
    expect(text).toContain("support@baobab-app.ca");
    expect(text).toContain("Fondateur de Baobab");
    expect(text).toContain("13. Contact");
    expect(text).not.toMatch(/\[ADRESSE\]|\[RESPONSABLE\]/);
  });

  it("les conditions d'utilisation annoncent les sanctions auxquelles le message de refus renvoie", () => {
    const { container } = render(<TermsOfServiceContent />);
    expect(container.textContent).toContain("bannissement à la quinzième");
    expect(container.textContent).toContain("support@baobab-app.ca");
  });
});
