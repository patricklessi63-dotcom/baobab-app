// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, waitFor, cleanup } from "@testing-library/react";

// Retour du lien « Confirmer mon adresse e-mail » (web), sur le VRAI App.jsx.
// Panne du 10 décembre 2026 : chargement sans fin après le clic. supabase-js
// (vérifié en 2.112.3) émet INITIAL_SESSION avec la session AVANT SIGNED_IN ;
// seul le second était intercepté, donc l'app chargeait le profil pendant la
// déconnexion, puis revenait sur l'écran d'attente sans session.

const mocks = vi.hoisted(() => ({
  authCb: null,
  signOut: vi.fn(),
  gate: null,
  finishSignOut: null,
}));

vi.mock("./components/SocialShell", () => ({ default: () => <div data-testid="shell" /> }));

vi.mock("./supabaseClient", () => {
  const ME_AUTH = "auth-me";
  const makeBuilder = (table) => {
    const b = {};
    ["select", "neq", "lt", "lte", "order", "range", "limit", "is", "ilike", "or", "match", "contains", "not", "update", "delete", "upsert", "insert", "eq", "gt", "gte", "in"].forEach((m) => { b[m] = vi.fn(() => b); });
    const run = async (single) => {
      await mocks.gate; // laisse le test décider quand le réseau répond
      return table === "profiles" && single
        ? { data: { id: "profile-me", user_id: ME_AUTH, name: "Moi", onboarding_completed_at: "2026-01-01T00:00:00Z" }, error: null }
        : { data: single ? null : [], error: null };
    };
    b.single = vi.fn(() => run(true));
    b.maybeSingle = vi.fn(() => run(true));
    b.then = (resolve, reject) => run(false).then(resolve, reject);
    return b;
  };
  const supabase = {
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
      getUser: vi.fn(() => Promise.resolve({ data: { user: { id: ME_AUTH } } })),
      onAuthStateChange: vi.fn((cb) => {
        mocks.authCb = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
      signOut: (...a) => mocks.signOut(...a),
    },
    from: vi.fn((table) => makeBuilder(table)),
    rpc: vi.fn(async () => { await mocks.gate; return { data: { likers: [], admirers_count: 0 }, error: null }; }),
    channel: vi.fn(() => { const ch = {}; ch.on = vi.fn(() => ch); ch.subscribe = vi.fn(() => ch); ch.send = vi.fn(); return ch; }),
    removeChannel: vi.fn(),
    storage: { from: vi.fn(() => ({ upload: vi.fn(), remove: vi.fn(), getPublicUrl: vi.fn(() => ({ data: { publicUrl: "" } })) })) },
    functions: { invoke: vi.fn(() => Promise.resolve({ data: null, error: null })) },
  };
  return { supabase };
});

import App from "./App";
import "./Auth"; // chargé d'avance : App l'importe à la demande, lent sous charge

const SESSION = { user: { id: "auth-me", email: "me@x.test" } };
const VERIFIED = /Ton adresse a bien été vérifiée/;
const CONFIRM_URL = "/?verified=1#access_token=jeton&refresh_token=r&token_type=bearer&type=signup";
const DEAD_URL = "/?verified=1#error=access_denied&error_code=otp_expired";
const finishSignOut = (ok) => act(async () => { mocks.finishSignOut(ok); await new Promise((r) => setTimeout(r, 0)); });
const emit = (event, session) => act(async () => { mocks.authCb(event, session); await new Promise((r) => setTimeout(r, 0)); });
let openGate;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authCb = null;
  mocks.gate = new Promise((r) => { openGate = r; });
  // Comme supabase-js (ordre vérifié en 2.112.3) : la déconnexion passe par le
  // réseau, donc SIGNED_IN arrive avant elle ; elle émet SIGNED_OUT puis se
  // résout. Aucun minuteur : c'est le test qui dit quand le réseau répond.
  mocks.finishSignOut = null;
  mocks.signOut.mockReset().mockImplementation(() => new Promise((resolve) => {
    mocks.finishSignOut = (ok = true) => {
      if (ok) mocks.authCb("SIGNED_OUT", null);
      resolve({ error: ok ? null : new Error("réseau") });
    };
  }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }));
});
afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); });

async function mountAt(url) {
  window.history.replaceState({}, "", url);
  render(<App />);
  await waitFor(() => expect(mocks.authCb).toBeTypeOf("function"));
}

describe("App — retour du lien de confirmation d'adresse", () => {
  it("INITIAL_SESSION puis SIGNED_IN (ordre réel) : écran « Email vérifié », pas de chargement sans fin", async () => {
    await mountAt(CONFIRM_URL);
    await emit("INITIAL_SESSION", SESSION);
    await emit("SIGNED_IN", SESSION);
    await finishSignOut(true);
    await act(async () => { openGate(); await new Promise((r) => setTimeout(r, 20)); });
    expect(await screen.findByText(VERIFIED, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByTestId("shell")).not.toBeInTheDocument();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Ta session a expiré")).not.toBeInTheDocument();
  });

  it("déconnexion en échec (réseau) : l'écran « Email vérifié » s'affiche quand même", async () => {
    await mountAt(CONFIRM_URL);
    openGate();
    await emit("INITIAL_SESSION", SESSION);
    await emit("SIGNED_IN", SESSION);
    await finishSignOut(false);
    expect(await screen.findByText(VERIFIED, {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it("lien sans session (déjà utilisé) : la connexion suivante n'est PAS annulée", async () => {
    await mountAt(DEAD_URL);
    openGate();
    await emit("INITIAL_SESSION", null);
    await emit("SIGNED_IN", SESSION);
    expect(await screen.findByTestId("shell", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("ancien lien ouvert alors qu'on est connecté : on reste connecté", async () => {
    await mountAt(DEAD_URL);
    openGate();
    await emit("INITIAL_SESSION", SESSION);
    expect(await screen.findByTestId("shell", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("session coupée pendant le chargement initial : écran de connexion, pas de chargement sans fin", async () => {
    await mountAt("/");
    await emit("INITIAL_SESSION", SESSION);
    await emit("SIGNED_OUT", null);
    await act(async () => { openGate(); await new Promise((r) => setTimeout(r, 20)); });
    expect(await screen.findByText("Ta session a expiré", {}, { timeout: 5000 })).toBeInTheDocument();
  });
});
