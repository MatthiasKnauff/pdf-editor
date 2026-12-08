// Symbole (Tabler Icons, MIT) – fest eingebaut, funktioniert offline

import open from "tabler-svg/folder-open.svg?raw";
import save from "tabler-svg/device-floppy.svg?raw";
import saveAs from "tabler-svg/file-export.svg?raw";
import print from "tabler-svg/printer.svg?raw";
import undo from "tabler-svg/arrow-back-up.svg?raw";
import redo from "tabler-svg/arrow-forward-up.svg?raw";
import select from "tabler-svg/pointer.svg?raw";
import hand from "tabler-svg/hand-stop.svg?raw";
import zoomIn from "tabler-svg/zoom-in.svg?raw";
import zoomOut from "tabler-svg/zoom-out.svg?raw";
import fitWidth from "tabler-svg/arrows-horizontal.svg?raw";
import fitPage from "tabler-svg/file.svg?raw";
import search from "tabler-svg/search.svg?raw";
import textEdit from "tabler-svg/cursor-text.svg?raw";
import text from "tabler-svg/typography.svg?raw";
import note from "tabler-svg/message.svg?raw";
import highlight from "tabler-svg/highlight.svg?raw";
import ink from "tabler-svg/pencil.svg?raw";
import line from "tabler-svg/line.svg?raw";
import arrow from "tabler-svg/arrow-up-right.svg?raw";
import daneben from "tabler-svg/layout-columns.svg?raw";
import haus from "tabler-svg/home.svg?raw";
import rect from "tabler-svg/square.svg?raw";
import ellipse from "tabler-svg/circle.svg?raw";
import stamp from "tabler-svg/rubber-stamp.svg?raw";
import signature from "tabler-svg/signature.svg?raw";
import image from "tabler-svg/photo.svg?raw";
import scale from "tabler-svg/ruler-measure.svg?raw";
import measure from "tabler-svg/ruler-2.svg?raw";
import area from "tabler-svg/shape.svg?raw";
import compare from "tabler-svg/layers-difference.svg?raw";
import rotateLeft from "tabler-svg/rotate.svg?raw";
import rotateRight from "tabler-svg/rotate-clockwise.svg?raw";
import trash from "tabler-svg/trash.svg?raw";
import blank from "tabler-svg/file-plus.svg?raw";
import insert from "tabler-svg/file-import.svg?raw";
import extract from "tabler-svg/file-arrow-right.svg?raw";
import split from "tabler-svg/scissors.svg?raw";
import ocr from "tabler-svg/text-recognition.svg?raw";
import users from "tabler-svg/users.svg?raw";
import forms from "tabler-svg/forms.svg?raw";
import reset from "tabler-svg/eraser.svg?raw";
import close from "tabler-svg/x.svg?raw";
import up from "tabler-svg/chevron-up.svg?raw";
import down from "tabler-svg/chevron-down.svg?raw";
import check from "tabler-svg/check.svg?raw";
import upload from "tabler-svg/upload.svg?raw";
import download from "tabler-svg/download.svg?raw";
import calibrate from "tabler-svg/ruler.svg?raw";
import files from "tabler-svg/files.svg?raw";

import arrowLeft from "tabler-svg/arrow-left.svg?raw";
import info from "tabler-svg/file-info.svg?raw";
import folderOpen from "tabler-svg/folder-open.svg?raw";
import settings from "tabler-svg/settings.svg?raw";
import help from "tabler-svg/help-circle.svg?raw";
import about from "tabler-svg/info-circle.svg?raw";
import lock from "tabler-svg/lock.svg?raw";
import refresh from "tabler-svg/refresh.svg?raw";
import fileText from "tabler-svg/file-text.svg?raw";
import copy from "tabler-svg/copy.svg?raw";
import clipboard from "tabler-svg/clipboard.svg?raw";
import bookmark from "tabler-svg/bookmark.svg?raw";
import messages from "tabler-svg/messages.svg?raw";
import layers from "tabler-svg/stack-2.svg?raw";
import paperclip from "tabler-svg/paperclip.svg?raw";
import underline from "tabler-svg/underline.svg?raw";
import strike from "tabler-svg/strikethrough.svg?raw";
import eye from "tabler-svg/eye.svg?raw";
import eyeOff from "tabler-svg/eye-off.svg?raw";
import chevronRight from "tabler-svg/chevron-right.svg?raw";
import edit from "tabler-svg/edit.svg?raw";
import cloud from "tabler-svg/cloud.svg?raw";
import marker from "tabler-svg/brush.svg?raw";
import link from "tabler-svg/plug-connected.svg?raw";

const ICONS = { daneben, haus, users, cloud, portal: cloud, marker, link, cross: close, edit, arrowLeft, info, folderOpen, settings, help, about, lock, refresh, fileText, copy, clipboard, bookmark, messages, layers, paperclip, underline, strike, eye, eyeOff, chevronRight, open, save, saveAs, print, undo, redo, select, hand, zoomIn, zoomOut, fitWidth, fitPage, search, textEdit, text, note, highlight, ink, line, arrow, rect, ellipse, stamp, signature, image, scale, measure, area, compare, rotateLeft, rotateRight, trash, blank, insert, extract, split, ocr, forms, reset, close, up, down, check, upload, download, calibrate, files };
export type IconName = keyof typeof ICONS;

// Farben je Funktionsgruppe (wie Office): Datei blau, Bearbeiten bunt, Plan petrol, Löschen rot …
const BLUE = "#2b6cd6", TEAL = "#0e8a7e", RED = "#d64541", AMBER = "#d98a00", PURPLE = "#7a4fd0", GREEN = "#2e9655", ORANGE = "#e06a1b", SLATE = "#55606e";
const COLORS: Partial<Record<IconName, string>> = {
  open: AMBER, folderOpen: AMBER, save: BLUE, saveAs: BLUE, print: SLATE, upload: BLUE, download: BLUE, files: BLUE, info: BLUE, fileText: BLUE,
  undo: BLUE, redo: BLUE, select: SLATE, hand: SLATE, zoomIn: BLUE, zoomOut: BLUE, fitWidth: BLUE, fitPage: BLUE, search: BLUE,
  textEdit: PURPLE, text: PURPLE, note: AMBER, highlight: AMBER, underline: PURPLE, strike: RED, ink: ORANGE, line: TEAL, arrow: TEAL, rect: GREEN, ellipse: GREEN,
  stamp: RED, signature: BLUE, image: GREEN,
  scale: TEAL, measure: TEAL, area: TEAL, calibrate: TEAL, compare: TEAL,
  rotateLeft: BLUE, rotateRight: BLUE, trash: RED, blank: BLUE, insert: GREEN, extract: ORANGE, split: ORANGE,
  users: TEAL, ocr: PURPLE, forms: PURPLE, reset: RED, settings: SLATE, help: BLUE, about: BLUE, lock: AMBER, refresh: GREEN,
  cloud: RED, portal: TEAL, marker: AMBER, check: GREEN, cross: RED, link: TEAL,
  copy: BLUE, clipboard: AMBER, bookmark: ORANGE, messages: AMBER, layers: TEAL, paperclip: SLATE, edit: PURPLE,
};

/** SVG-Symbol als Element */
export function icon(name: IconName, size = 20): SVGElement {
  const t = document.createElement("template");
  t.innerHTML = ICONS[name].trim();
  const svg = t.content.firstElementChild as SVGElement;
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("stroke-width", "1.6");
  svg.removeAttribute("class");
  svg.classList.add("icon");
  const c = COLORS[name];
  if (c) svg.style.setProperty("--ic", c);
  svg.setAttribute("aria-hidden", "true");
  return svg;
}
