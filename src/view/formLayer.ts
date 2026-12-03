// Formularfelder direkt auf der Seite ausfüllen

import type { Session } from "../core/session";
import type { FormValue, PageRef } from "../core/types";
import type { PageViewport } from "../core/viewport";
import type { FormWidget } from "../core/forms";

export let showFormFields = true;
export function setShowFormFields(v: boolean) {
  showFormFields = v;
}

function valueOf(session: Session, w: FormWidget): FormValue {
  return w.name in session.state.form ? session.state.form[w.name] : w.initial;
}

function setValue(session: Session, name: string, v: FormValue) {
  if (session.state.form[name] === v) return;
  session.update((s) => ({ ...s, form: { ...s.form, [name]: v } }));
}

export function buildFormLayer(el: HTMLDivElement, session: Session, ref: PageRef, vp: PageViewport) {
  el.replaceChildren();
  if (ref.src !== 0) return;
  const widgets = session.formWidgets.filter((w) => w.pageIndex === ref.index);
  el.classList.toggle("highlight", showFormFields);
  for (const w of widgets) {
    const r = vp.rectToView(w.rect);
    let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const v = valueOf(session, w);
    switch (w.kind) {
      case "text":
      case "multiline": {
        const t = w.kind === "multiline" ? document.createElement("textarea") : document.createElement("input");
        t.value = String(v ?? "");
        if (w.maxLength) t.maxLength = w.maxLength;
        t.style.fontSize = `${Math.max(8, Math.min(r.h * 0.62, 14 * vp.scale))}px`;
        t.addEventListener("change", () => setValue(session, w.name, t.value));
        input = t;
        break;
      }
      case "check": {
        const c = document.createElement("input");
        c.type = "checkbox";
        c.checked = !!v;
        c.addEventListener("change", () => setValue(session, w.name, c.checked));
        input = c;
        break;
      }
      case "radio": {
        const c = document.createElement("input");
        c.type = "radio";
        c.name = `radio-${ref.id}-${w.name}`;
        c.checked = v === w.exportValue;
        c.addEventListener("change", () => c.checked && setValue(session, w.name, w.exportValue ?? ""));
        input = c;
        break;
      }
      case "select":
      case "list": {
        const sel = document.createElement("select");
        for (const o of ["", ...(w.options ?? [])]) {
          const opt = document.createElement("option");
          opt.value = o;
          opt.textContent = o;
          sel.append(opt);
        }
        sel.value = String(v ?? "");
        sel.style.fontSize = `${Math.max(8, Math.min(r.h * 0.6, 14 * vp.scale))}px`;
        sel.addEventListener("change", () => setValue(session, w.name, sel.value));
        input = sel;
        break;
      }
    }
    input.className = `ff ff-${w.kind}`;
    input.dataset.name = w.name;
    if (w.exportValue !== undefined) input.dataset.value = w.exportValue;
    input.disabled = w.readOnly;
    input.title = w.name;
    Object.assign(input.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    el.append(input);
  }
}

/** Werte nachziehen (Rückgängig, Zurücksetzen), ohne Felder neu aufzubauen – Fokus bleibt erhalten */
export function syncFormLayer(el: HTMLDivElement, session: Session) {
  el.classList.toggle("highlight", showFormFields);
  for (const input of el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(".ff")) {
    const w = session.formWidgets.find((x) => x.name === input.dataset.name);
    if (!w) continue;
    const v = valueOf(session, w);
    if (input instanceof HTMLInputElement && input.type === "checkbox") input.checked = !!v;
    else if (input instanceof HTMLInputElement && input.type === "radio") input.checked = v === input.dataset.value;
    else if (document.activeElement !== input && input.value !== String(v ?? "")) input.value = String(v ?? "");
  }
}
