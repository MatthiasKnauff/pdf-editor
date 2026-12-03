// Ein Dialog-Baustein für alle Rückfragen der App (statt vieler Einzellösungen)

export interface DialogButton<T> {
  label: string;
  value: T;
  primary?: boolean;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) e.append(c);
  return e;
}

/** Modaler Dialog. Liefert den Wert des gedrückten Knopfs, Esc/Schließen = cancelValue */
export function modal<T>(opts: {
  title: string;
  body: Node | string;
  buttons: DialogButton<T>[];
  cancelValue: T;
  wide?: boolean;
  onOpen?: (root: HTMLElement, close: (v: T) => void) => void;
  /** vor dem Schließen prüfen; false = offen lassen */
  validate?: (v: T) => boolean;
}): Promise<T> {
  return new Promise((resolve) => {
    const back = el("div", { class: "dlg-back" });
    const box = el("div", { class: "dlg" + (opts.wide ? " wide" : ""), role: "dialog", "aria-modal": "true" });
    const head = el("div", { class: "dlg-head" }, opts.title);
    const body = el("div", { class: "dlg-body" });
    body.append(opts.body);
    const foot = el("div", { class: "dlg-foot" });
    const prevFocus = document.activeElement as HTMLElement | null;

    const close = (v: T) => {
      if (v !== opts.cancelValue && opts.validate && !opts.validate(v)) return;
      document.removeEventListener("keydown", onKey, true);
      back.remove();
      prevFocus?.focus?.();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(opts.cancelValue);
      } else if (e.key === "Enter" && !(e.target instanceof HTMLTextAreaElement)) {
        const p = opts.buttons.find((b) => b.primary);
        if (p) {
          e.preventDefault();
          e.stopPropagation();
          close(p.value);
        }
      }
    };
    for (const b of opts.buttons) {
      const btn = el("button", { class: b.primary ? "btn primary" : "btn" }, b.label);
      btn.addEventListener("click", () => close(b.value));
      foot.append(btn);
    }
    box.append(head, body, foot);
    back.append(box);
    document.body.append(back);
    document.addEventListener("keydown", onKey, true);
    opts.onOpen?.(box, close);
    const first = box.querySelector<HTMLElement>("input, textarea, select") ?? foot.querySelector<HTMLElement>(".primary");
    first?.focus();
  });
}

export function alertBox(title: string, text: string) {
  return modal({ title, body: el("p", {}, text), buttons: [{ label: "OK", value: true, primary: true }], cancelValue: true });
}

export function confirmBox(title: string, text: string, yes = "Ja", no = "Abbrechen") {
  return modal({
    title,
    body: el("p", {}, text),
    buttons: [{ label: no, value: false }, { label: yes, value: true, primary: true }],
    cancelValue: false,
  });
}

/** Drei Möglichkeiten, z. B. Speichern / Nicht speichern / Abbrechen */
export function choiceBox<T extends string>(title: string, text: string, choices: DialogButton<T>[], cancel: T) {
  return modal({ title, body: el("p", {}, text), buttons: choices, cancelValue: cancel });
}

export async function promptBox(title: string, label: string, value = "", opts: { multiline?: boolean; type?: string } = {}) {
  const input = opts.multiline
    ? el("textarea", { rows: "5" })
    : el("input", { type: opts.type ?? "text" });
  (input as HTMLInputElement).value = value;
  const body = el("label", { class: "field" }, el("span", {}, label), input);
  const ok = await modal({
    title,
    body,
    buttons: [{ label: "Abbrechen", value: false }, { label: "OK", value: true, primary: true }],
    cancelValue: false,
    onOpen: () => setTimeout(() => (input as HTMLInputElement).select?.(), 0),
  });
  return ok ? (input as HTMLInputElement).value : null;
}

// ---- kurze Hinweise unten rechts ----
export function toast(text: string, kind: "ok" | "error" | "info" = "ok", ms = 2600) {
  let host = document.querySelector<HTMLElement>(".toasts");
  if (!host) {
    host = el("div", { class: "toasts" });
    document.body.append(host);
  }
  const t = el("div", { class: "toast " + kind }, text);
  host.append(t);
  setTimeout(() => t.remove(), kind === "error" ? ms * 2 : ms);
}

// ---- Fortschritt für längere Arbeiten (Drucken, Texterkennung, …) ----
export interface Progress {
  set(done: number, total: number, text?: string): void;
  readonly cancelled: boolean;
  close(): void;
}

export function progress(title: string, cancellable = true): Progress {
  const bar = el("div", { class: "bar" }, el("div", { class: "fill" }));
  const txt = el("div", { class: "muted" }, "");
  const back = el("div", { class: "dlg-back" });
  const box = el("div", { class: "dlg" }, el("div", { class: "dlg-head" }, title), el("div", { class: "dlg-body" }, txt, bar));
  let cancelled = false;
  if (cancellable) {
    const b = el("button", { class: "btn" }, "Abbrechen");
    b.onclick = () => {
      cancelled = true;
      b.textContent = "Wird abgebrochen …";
    };
    box.append(el("div", { class: "dlg-foot" }, b));
  }
  back.append(box);
  document.body.append(back);
  return {
    set(done, total, text) {
      (bar.firstChild as HTMLElement).style.width = `${total ? (100 * done) / total : 0}%`;
      if (text !== undefined) txt.textContent = text;
    },
    get cancelled() {
      return cancelled;
    },
    close() {
      back.remove();
    },
  };
}
