/**
 * Rückgängig/Wiederholen für einen unveränderlichen Zustand.
 * Ein einziges Modul für alle Änderungen (Anmerkungen, Seiten, Formular, Maßstab).
 */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];

  constructor(private current: T, private limit = 200) {}

  get state(): T {
    return this.current;
  }

  get canUndo() {
    return this.past.length > 0;
  }

  get canRedo() {
    return this.future.length > 0;
  }

  /** neuen Zustand übernehmen (alter wandert auf den Rückgängig-Stapel) */
  push(next: T) {
    if (next === this.current) return;
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.current = next;
  }

  undo(): boolean {
    const prev = this.past.pop();
    if (prev === undefined) return false;
    this.future.push(this.current);
    this.current = prev;
    return true;
  }

  redo(): boolean {
    const next = this.future.pop();
    if (next === undefined) return false;
    this.past.push(this.current);
    this.current = next;
    return true;
  }

  /** Änderung von außen in alle Stände übernehmen (z. B. Striche anderer aus dem Bauportal) – ohne eigene Rückgängig-Stufe */
  mapAll(fn: (s: T) => T) {
    this.past = this.past.map(fn);
    this.future = this.future.map(fn);
    this.current = fn(this.current);
  }

  /** Verlauf leeren, z. B. nach dem Öffnen einer Datei */
  reset(state: T) {
    this.past = [];
    this.future = [];
    this.current = state;
  }
}
