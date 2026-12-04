// Bauportal: einen Plan aus dem Bauportal öffnen und darauf kommentieren.
// Der Link pdfeditor://open?u=<Adresse> kommt vom Knopf „Im PDF-Editor öffnen“ (Bauportal oder Partnerportal). Die Adresse
// beschreibt den Plan ({ name, wer, pdf, striche, bild }); der Schlüssel darin gilt nur für diesen einen Plan.
// Eigene Skizzen-Formen gehen sofort als Skizzenstriche ins Bauportal, die Striche der anderen kommen alle paar Sekunden
// herein (nur ansehen). Alles andere (Messen, Seiten, Stempel …) bleibt im Editor und wird lokal gespeichert.

import { invoke } from "@tauri-apps/api/core";
import type { Session } from "../core/session";
import type { Annot, DocState, PageRef } from "../core/types";
import { isLocked } from "../core/geometry";
import { bildPng } from "./bildpng";
import { anchorOf, annotOf, pageOfAnchor, strokeFrame, strokeKey, strokeOf, syncable, type RemoteStroke } from "../core/portal";

export interface Plan {
  name: string;
  /** als wer gezeichnet wird */
  wer: string;
  pdf: string;
  striche: string;
  /** Adresse der Unterschriften-Bilder (+ Kennung) */
  bild?: string;
  /** wen man einladen kann / Einladungen anlegen (fehlt z. B. im Partnerportal) */
  kollegen?: string;
  einladen?: string;
  /** wer dabei ist, Links teilen (fehlt im Neuaufbau noch) */
  runde?: string;
}

export const isPortalLink = (s: string) => s.trim().toLowerCase().startsWith("pdfeditor://");

/** Adresse der Planbeschreibung aus dem Link */
function planAddress(link: string): string {
  const u = new URL(link.trim());
  const target = u.searchParams.get("u");
  if (!target) throw new Error("Der Link enthält keinen Plan.");
  return target;
}

/** Adresse eines einzelnen Strichs/Bildes: Kennung an den Pfad (der Schlüssel kann als ?t= dahinter stehen) */
function withId(base: string, id: string) {
  const u = new URL(base);
  u.pathname = `${u.pathname.replace(/\/$/, "")}/${encodeURIComponent(id)}`;
  return u.href;
}

/** Fehler des Bauportals mit HTTP-Status (401: Verbindung getrennt, 404: Link abgelaufen) */
export class PortalError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
/** Rust liefert Fehler als „Status|Meldung“ */
function portalError(e: unknown): Error {
  const m = /^(\d{3})\|([\s\S]*)$/.exec(String(e));
  return m ? new PortalError(Number(m[1]), m[2]) : new Error(String(e));
}
export const json = <T>(method: "GET" | "POST" | "DELETE", url: string, body?: unknown, token?: string) =>
  invoke<T>("portal_json", { method, url, body: body ?? null, token: token ?? null }).catch((e) => {
    throw portalError(e);
  });
const bytes = async (url: string) =>
  new Uint8Array(
    await invoke<ArrayBuffer>("portal_bytes", { url }).catch((e) => {
      throw portalError(e);
    }),
  );

/** Plan laden: Beschreibung (Adressen relativ zur Beschreibung) und PDF */
export async function loadPlan(link: string): Promise<{ plan: Plan; pdf: Uint8Array }> {
  const at = planAddress(link);
  const d = await json<Partial<Plan>>("GET", at);
  if (!d.pdf || !d.striche) throw new Error("Unerwartete Antwort des Bauportals");
  const abs = (p: string) => new URL(p, at).href;
  const plan: Plan = { name: d.name || "Plan.pdf", wer: d.wer ?? "", pdf: abs(d.pdf), striche: abs(d.striche), ...(d.bild ? { bild: abs(d.bild) } : {}),
    ...(d.kollegen && d.einladen ? { kollegen: abs(d.kollegen), einladen: abs(d.einladen) } : {}), ...(d.runde ? { runde: abs(d.runde) } : {}) };
  return { plan, pdf: await bytes(plan.pdf) };
}

/** Wen man auf diesem Plan zum Mitskizzieren einladen kann (Randleiste „Zusammenarbeit“) */
export async function kollegen(plan: Plan): Promise<{ id: string; name: string }[]> {
  return plan.kollegen ? (await json<{ kollegen: { id: string; name: string }[] }>("GET", plan.kollegen)).kollegen : [];
}

/** Einladen – sie sehen den Hinweis im Bauportal, im verbundenen PDF-Editor geht dieselbe Datei gleich auf */
export async function einladenAn(plan: Plan, an: string[]): Promise<number> {
  return (await json<{ eingeladen: number }>("POST", plan.einladen!, { an })).eingeladen;
}

export type SyncStatus = { ok: true; text: string } | { ok: false; text: string };

const mapAnnots = (s: DocState, fn: (a: Annot) => Annot | null): DocState => {
  const annots: DocState["annots"] = {};
  for (const [id, l] of Object.entries(s.annots)) annots[id] = l.map(fn).filter((a): a is Annot => a !== null);
  return { ...s, annots };
};

/** Takt beim gemeinsamen Skizzieren (04.12.2026: 1–2 s waren zu lang): eigene Striche nach dem Zeichnen gleich hinaus,
 *  fremde so oft holen wie die Seite im Bauportal */
const PUSH_MS = 120, POLL_MS = 700;

/** Laufender Abgleich eines Registers mit dem Bauportal */
export class PortalSync {
  /** eigene Striche im Bauportal: Kennung → Inhalt beim letzten Abgleich */
  private present = new Map<string, string>();
  /** Inhalt aller Striche, wie das Bauportal sie zuletzt lieferte (erkennt Änderungen auf der Webseite) */
  private seen = new Map<string, string>();
  private images = new Map<string, string>();
  private chain: Promise<void> = Promise.resolve();
  private pushTimer = 0;
  private pollTimer = 0;
  private off: () => void;
  private failed = false;
  private busy = 0;
  status: SyncStatus = { ok: true, text: "Bauportal: verbunden" };

  constructor(private session: Session, readonly plan: Plan, private onStatus: (s: SyncStatus) => void) {
    session.portal = { transferred: (a) => !!a.remote || syncable(a) };
    this.off = session.on((r) => {
      if (r !== "state") return;
      clearTimeout(this.pushTimer);
      this.pushTimer = window.setTimeout(() => this.queue(() => this.push()), PUSH_MS);
    });
    this.queue(() => this.poll());
    // wie im Bauportal (700 ms): sichtbar oft nachfragen, sonst alle 5 s; nie zwei Abfragen übereinander
    let zuletzt = Date.now();
    this.pollTimer = window.setInterval(() => {
      if (this.busy || (document.visibilityState !== "visible" && Date.now() - zuletzt < 5000)) return;
      zuletzt = Date.now();
      this.queue(() => this.poll());
    }, POLL_MS);
  }

  stop() {
    clearTimeout(this.pushTimer);
    clearInterval(this.pollTimer);
    this.off();
  }

  /** noch nicht übertragene Änderungen abwarten (vor dem Schließen) */
  async flush() {
    clearTimeout(this.pushTimer);
    this.queue(() => this.push());
    await this.chain;
  }

  private queue(job: () => Promise<void>) {
    this.busy++;
    this.chain = this.chain.then(job).then(
      () => this.report(true),
      (e) => this.report(false, e),
    ).finally(() => void this.busy--);
  }

  private report(ok: boolean, e?: unknown) {
    const text = ok ? `Bauportal: verbunden${this.plan.wer ? ` als ${this.plan.wer}` : ""}` : `Bauportal nicht erreichbar – wird erneut versucht (${String(e)})`;
    if (ok === !this.failed && this.status.text === text) return;
    this.failed = !ok;
    this.status = ok ? { ok: true, text } : { ok: false, text };
    this.onStatus(this.status);
  }

  /** Umrechnung für eine Seite – nur Seiten des Plans selbst (nicht eingefügte oder leere Seiten) */
  private frame(ref: PageRef) {
    if (ref.src !== 0) return null;
    const p = this.session.sources[0]?.pages[ref.index];
    return p ? strokeFrame(p.bbox, p.rotate) : null;
  }

  private remap(localId: string, remote: Annot["remote"]) {
    this.session.applyRemote((s) => mapAnnots(s, (a) => (a.id === localId ? { ...a, remote } : a)));
  }

  /** eigene Änderungen übertragen */
  private async push() {
    const st = this.session.state;
    const keep = new Set<string>();
    const send: { id: string; anker: string; key: string; stroke: NonNullable<ReturnType<typeof strokeOf>> }[] = [];
    for (const ref of st.pages) {
      const vp = this.frame(ref);
      if (!vp) continue;
      for (const a of st.annots[ref.id] ?? []) {
        if (isLocked(a) || !syncable(a)) continue;
        const stroke = strokeOf(a, vp, await bildPng(a));
        if (!stroke) continue;
        const anker = anchorOf(ref.index);
        const key = anker + strokeKey(stroke);
        if (a.remote && this.present.get(a.remote.id) === key) keep.add(a.remote.id);
        else send.push({ id: a.id, anker, key, stroke });
      }
    }
    // gelöscht oder geändert: alten Strich entfernen (Ändern = neu anlegen, wie im Bauportal)
    for (const id of [...this.present.keys()]) {
      if (keep.has(id)) continue;
      await json("DELETE", withId(this.plan.striche, id));
      this.present.delete(id);
      this.seen.delete(id);
    }
    for (const x of send) {
      const r = await json<{ id: string }>("POST", this.plan.striche, { anker: x.anker, ...x.stroke });
      this.present.set(r.id, x.key);
      this.remap(x.id, { id: r.id, own: true, ...(this.plan.wer ? { by: this.plan.wer } : {}) });
    }
  }

  private async image(id: string): Promise<string | undefined> {
    if (!this.plan.bild) return undefined;
    let url = this.images.get(id);
    if (!url) {
      const b = await bytes(withId(this.plan.bild, id));
      let bin = "";
      for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
      url = `data:image/png;base64,${btoa(bin)}`;
      this.images.set(id, url);
    }
    return url;
  }

  /** Striche aus dem Bauportal holen: neue zeigen, gelöschte entfernen, auf der Webseite geänderte ersetzen */
  private async poll() {
    const list = (await json<{ striche: RemoteStroke[] }>("GET", this.plan.striche)).striche ?? [];
    const ids = new Set(list.map((r) => r.id));
    const st = this.session.state;
    const inState = new Set<string>();
    for (const l of Object.values(st.annots)) for (const a of l) if (a.remote) inState.add(a.remote.id);
    const add: { pageId: string; annot: Annot }[] = [];
    const replaced = new Set<string>();
    for (const r of list) {
      const raw = JSON.stringify(r.werte);
      const known = this.seen.get(r.id);
      this.seen.set(r.id, raw);
      // eigene, gerade übertragene oder lokal schon gelöschte (Löschen läuft noch) nicht wieder hereinholen
      if (this.present.has(r.id) && known === undefined) continue;
      if (inState.has(r.id) || this.present.has(r.id)) {
        if (known === undefined || known === raw) continue;
        replaced.add(r.id); // auf der Webseite geändert
      }
      const index = pageOfAnchor(r.werte.anker);
      const ref = index === null ? undefined : st.pages.find((p) => p.src === 0 && p.index === index);
      const vp = ref && this.frame(ref);
      if (!ref || !vp) continue;
      const annot = annotOf(r, vp, r.werte.form === "bild" && r.werte.bild ? await this.image(String(r.werte.bild)) : undefined);
      if (!annot) continue;
      add.push({ pageId: ref.id, annot });
      if (r.eigen) {
        const s = strokeOf(annot, vp, annot.type === "image" ? annot.dataUrl.split(",")[1] : null);
        if (s) this.present.set(r.id, anchorOf(ref.index) + strokeKey(s));
      }
    }
    const gone = [...inState].filter((id) => !ids.has(id));
    for (const id of gone) {
      this.present.delete(id);
      this.seen.delete(id);
    }
    if (!add.length && !gone.length) return;
    const drop = new Set([...gone, ...replaced]);
    this.session.applyRemote((s) => {
      const n = mapAnnots(s, (a) => (a.remote && drop.has(a.remote.id) ? null : a));
      for (const x of add) n.annots[x.pageId] = [...(n.annots[x.pageId] ?? []), x.annot];
      return n;
    });
  }
}
