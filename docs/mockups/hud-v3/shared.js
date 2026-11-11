/* Workspace v3 HUD mockup — shared chrome.
   Static only: no API calls, no app code. Theme follows ?theme=, else the
   stored preference, else the OS setting. */

import { agentDock } from "./shell.js?v=info-tips-20261110-5";

const THEME_KEY = "asa-mock-theme";
const params = new URLSearchParams(location.search);

export const theme = (() => {
  const asked = params.get("theme");
  if (asked === "dark" || asked === "light") return asked;
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "dark" || stored === "light") return stored;
  } catch {}
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
})();
document.documentElement.dataset.theme = theme;

/** Link to the same page in the other theme. */
export function themeLink(target = theme === "dark" ? "light" : "dark") {
  const next = new URLSearchParams(params);
  next.set("theme", target);
  return `?${next.toString()}`;
}

/** Wire the [data-theme-toggle] control and the logo for the current theme. */
export function applyChrome(page) {
  document.querySelectorAll("[data-theme-toggle]").forEach((node) => {
    node.href = themeLink();
    node.textContent = theme === "dark" ? "◑ DAY" : "◐ NIGHT";
  });
  const logo = document.querySelector("[data-logo]");
  if (logo) logo.src = theme === "dark" ? "icon_without_name_lon_web_dark.svg" : "icon_without_name_lon_web.svg";
  document.querySelectorAll(`[data-page="${page}"]`).forEach((node) => node.classList.add("on"));
  mountAgent(page);
  mountHelp();
}

/** Keep explanatory copy out of the layout, including inside native dialogs. */
function mountHelp() {
  let active = null;
  let closeTimer;
  const cancelClose = () => clearTimeout(closeTimer);
  function close() {
    cancelClose();
    if (!active) return;
    const { button, tip } = active;
    if (tip.hasAttribute("popover")) tip.hidePopover();
    tip.hidden = true;
    button.setAttribute("aria-expanded", "false");
    active = null;
  }
  const deferClose = () => {
    cancelClose();
    closeTimer = setTimeout(close, 180);
  };
  function position(button, tip) {
    const margin = 12, gap = 6;
    const anchor = button.getBoundingClientRect();
    const bounds = tip.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    const left = Math.max(margin, Math.min(anchor.left, width - bounds.width - margin));
    const below = anchor.bottom + gap;
    const top = below + bounds.height <= height - margin ? below : anchor.top - bounds.height - gap;
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(margin, Math.min(top, height - bounds.height - margin))}px`;
  }
  function open(button, tip) {
    cancelClose();
    if (active?.button === button) return;
    close();
    active = { button, tip };
    tip.hidden = false;
    if (tip.hasAttribute("popover")) tip.showPopover();
    position(button, tip);
    button.setAttribute("aria-expanded", "true");
  }
  document.querySelectorAll("button[data-help]:not([data-help-ready])").forEach((button, index) => {
    button.dataset.helpReady = "";
    const tip = document.createElement("div");
    tip.id = button.dataset.helpId || `info-tip-${index + 1}`;
    tip.className = "info-tip";
    tip.setAttribute("role", "tooltip");
    tip.textContent = button.dataset.help;
    tip.hidden = true;
    if (typeof tip.showPopover === "function") tip.setAttribute("popover", "manual");
    // Descendants of a modal stay interactive rather than becoming inert.
    (button.closest("dialog") || document.body).append(tip);
    button.setAttribute("aria-describedby", tip.id);
    button.setAttribute("aria-expanded", "false");
    let wasOpen = null;
    button.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "touch") open(button, tip);
    });
    const leave = (event) => { if (event.pointerType !== "touch") deferClose(); };
    button.addEventListener("pointerleave", leave);
    tip.addEventListener("pointerenter", cancelClose);
    tip.addEventListener("pointerleave", leave);
    button.addEventListener("focus", () => open(button, tip));
    button.addEventListener("blur", deferClose);
    button.addEventListener("pointerdown", () => { wasOpen = active?.button === button; });
    button.addEventListener("click", () => {
      const shouldClose = wasOpen ?? active?.button === button;
      wasOpen = null;
      if (shouldClose) close(); else open(button, tip);
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !active) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }, true);
  document.addEventListener("pointerdown", (event) => {
    if (active && !active.button.contains(event.target) && !active.tip.contains(event.target)) close();
  });
  document.addEventListener("scroll", (event) => {
    if (active && event.target !== active.tip) close();
  }, true);
  document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("close", close));
  window.addEventListener("resize", close);
  window.addEventListener("blur", close);
}

const AGENT_KEY = "asa-hud-agent-preview-v1";
const AGENT_PRESENTATION = "compact-strip-v1";
const PAGE_CONTEXTS = {
  "": "总览 · HUD v3 设计稿",
  layers: "数据覆盖 · 当前页面（无天区选区）",
  catalog: "用户资产 · HSC PDR3 Wide 2.1 HDF5 index（示例）",
  connectors: "连接器 · 当前列表（示例）",
  packages: "公开资源集 · 当前目录（示例）",
  workflow: "数据生产 · Euclid × DESI 流水线（示例）",
  system: "系统配置 · 当前页面（不含凭据）",
};
// The state always lives in memory first. Storage denial/quota never blocks UI.
let agentMemory;
let agentStorageAvailable = true;

function newPreviewSession(number) {
  return { id: `local-${number}`, title: `会话 ${number}`, draft: "", attachment: null, messages: [] };
}

function validAttachment(value) {
  return value === null || (value && Object.hasOwn(PAGE_CONTEXTS, value.page) &&
    typeof value.label === "string" && value.label.length <= 240);
}

function validAgentState(value) {
  return value?.version === 1 && typeof value.open === "boolean" &&
    Number.isSafeInteger(value.nextSession) && value.nextSession > 1 &&
    Array.isArray(value.sessions) && value.sessions.length > 0 &&
    value.sessions.every((session) => typeof session.id === "string" && typeof session.title === "string" &&
      typeof session.draft === "string" && session.draft.length <= 2000 && validAttachment(session.attachment) &&
      Array.isArray(session.messages) && session.messages.every((message) =>
        ["user", "preview"].includes(message.role) && typeof message.text === "string" && validAttachment(message.context))) &&
    value.sessions.some((session) => session.id === value.active);
}

function migrateAgentPresentation(state) {
  if (state.presentation !== AGENT_PRESENTATION) {
    state.open = false;
    state.presentation = AGENT_PRESENTATION;
  }
  return state;
}

function readAgentState() {
  if (agentMemory) return agentMemory;
  try {
    const stored = JSON.parse(sessionStorage.getItem(AGENT_KEY) || "null");
    if (validAgentState(stored)) agentMemory = stored;
  } catch { agentStorageAvailable = false; }
  agentMemory ??= { version: 1, open: false, active: "local-1", nextSession: 2, sessions: [newPreviewSession(1)] };
  return migrateAgentPresentation(agentMemory);
}

/** Mount after the page's main exists. Content and Agent are sibling layout rows,
    not an overlay; a scrollable main viewport keeps every inspector reachable. */
function mountAgent(page) {
  if (document.getElementById("workspace-agent")) return;
  const main = document.querySelector("body > main");
  if (!main) return;
  const viewport = document.createElement("div");
  viewport.id = "workspace-content";
  viewport.className = "workspace-content";
  main.before(viewport);
  viewport.append(main);
  document.querySelectorAll(".mock-note").forEach((node) => viewport.append(node));
  document.body.insertAdjacentHTML("beforeend", agentDock());
  document.body.classList.add("has-agent");
  const state = readAgentState();
  const currentPage = Object.hasOwn(PAGE_CONTEXTS, page) ? page : "";
  const currentContext = { page: currentPage, label: PAGE_CONTEXTS[currentPage] };
  const byId = (id) => document.getElementById(id);
  const panel = byId("agent-panel");
  const input = byId("agent-collapsed-input");
  const toggle = byId("agent-open");
  const messages = byId("agent-messages");
  const select = byId("agent-session-select");
  const attach = byId("agent-collapsed-attach");
  const feedback = byId("agent-feedback");
  const activeSession = () => state.sessions.find((session) => session.id === state.active);
  const announce = (text) => { feedback.textContent = text; };

  function storageLabel() {
    byId("agent-storage-note").textContent = agentStorageAvailable
      ? "仅本标签页暂存 · 不会上传"
      : "存储不可用 · 本页内存保留，切页可能丢失";
  }
  function persist() {
    agentMemory = state;
    try {
      sessionStorage.setItem(AGENT_KEY, JSON.stringify(state));
      agentStorageAvailable = true;
    } catch { agentStorageAvailable = false; }
    storageLabel();
  }
  function renderAttachment() {
    const attachment = activeSession().attachment;
    const samePage = attachment?.page === currentPage;
    byId("agent-current-context").textContent = `当前：${currentContext.label}`;
    byId("agent-attachment").hidden = !attachment;
    byId("agent-attachment-label").textContent = attachment
      ? `已附加${samePage ? "" : "（来自其他页面）"}：${attachment.label}` : "";
    attach.setAttribute("aria-pressed", String(Boolean(attachment)));
    const label = attachment ? "取消附加上下文" : "附加上下文";
    attach.querySelector("span").textContent = label;
    attach.setAttribute("aria-label", label);
    attach.title = attachment
      ? `已附加${samePage ? "" : "（来自其他页面）"}：${attachment.label}；点击取消`
      : `附加：${currentContext.label}`;
  }
  function appendMessage(role, text, context = null, example = false) {
    const article = document.createElement("article");
    article.className = `agent-message ${role}`;
    const label = document.createElement("span");
    label.className = "agent-message-role";
    label.textContent = example ? (role === "user" ? "YOU / 示例" : "AGENT / 示例，非模型回复")
      : (role === "user" ? "YOU / 本地消息" : "PREVIEW / 非模型回复");
    const copy = document.createElement("p");
    copy.textContent = text;
    article.append(label, copy);
    if (context) {
      const tag = document.createElement("small");
      tag.textContent = `附加上下文：${context.label}`;
      article.append(tag);
    }
    messages.append(article);
  }
  function renderMessages() {
    messages.replaceChildren();
    appendMessage("user", "帮我理解当前页面，并整理下一步可以做什么。", null, true);
    appendMessage("preview", "示例：可以围绕图层、资产或流水线继续讨论。点击「附加上下文」明确关联当前页面。这里仅展示对话结构，未读取真实数据，也不会调用模型或执行任务。", null, true);
    activeSession().messages.forEach((message) => appendMessage(message.role, message.text, message.context));
    messages.scrollTop = messages.scrollHeight;
  }
  function renderSession() {
    select.replaceChildren(...state.sessions.map((session) => new Option(`${session.title} · 本地`, session.id)));
    select.value = state.active;
    input.value = activeSession().draft;
    renderAttachment();
    renderMessages();
  }
  function setOpen(open, focus = false) {
    // Move focus out before hiding controls, including the transcript scroll area.
    if (!open && panel.contains(document.activeElement)) input.focus({ preventScroll: true });
    state.open = open;
    panel.hidden = !open;
    document.body.classList.toggle("agent-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    const label = open ? "收起对话" : "展开对话";
    toggle.querySelector("span").textContent = label;
    toggle.setAttribute("aria-label", label);
    toggle.title = label;
    toggle.querySelector("b").textContent = open ? "↓" : "↑";
    if (open) messages.scrollTop = messages.scrollHeight;
    if (focus) input.focus({ preventScroll: true });
    persist();
  }

  toggle.addEventListener("click", () => setOpen(!state.open, true));
  byId("agent-collapse").addEventListener("click", () => setOpen(false, true));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.open && !event.isComposing) {
      event.preventDefault();
      setOpen(false);
    }
  });
  input.addEventListener("input", () => { activeSession().draft = input.value; persist(); });
  function removeAttachment() {
    activeSession().attachment = null;
    renderAttachment();
    persist();
    announce("已取消上下文附加，下一条消息不会携带页面上下文。");
  }
  attach.addEventListener("click", () => {
    if (activeSession().attachment) { removeAttachment(); return; }
    activeSession().attachment = { ...currentContext };
    renderAttachment();
    persist();
    announce(`已附加：${currentContext.label}。可点击取消附加。`);
  });
  byId("agent-context-remove").addEventListener("click", () => {
    // The remove button is hidden with its chip; return focus to a visible control.
    attach.focus({ preventScroll: true });
    removeAttachment();
  });
  select.addEventListener("change", () => { state.active = select.value; renderSession(); persist(); });
  byId("agent-new-session").addEventListener("click", () => {
    const session = newPreviewSession(state.nextSession++);
    state.sessions.unshift(session);
    state.active = session.id;
    renderSession();
    setOpen(true, true);
    announce(`已新建本地${session.title}，没有连接模型。`);
  });
  byId("agent-collapsed-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) { input.focus(); announce("请输入消息后再发送。"); return; }
    const session = activeSession();
    const context = session.attachment ? { ...session.attachment } : null;
    session.messages.push(
      { role: "user", text, context },
      { role: "preview", text: "本地演示提示：消息仅保存在此预览中，未发送给任何模型。不会查询数据、调用工具或执行操作。", context: null },
    );
    session.draft = "";
    session.attachment = null;
    input.value = "";
    renderAttachment();
    setOpen(true, true);
    // Append only the new pair so the live log doesn't re-announce the history.
    session.messages.slice(-2).forEach((message) => appendMessage(message.role, message.text, message.context));
    messages.scrollTop = messages.scrollHeight;
    announce("消息已加入本地预览；没有调用模型或执行操作。");
  });
  // Save before full-page navigation, even when a browser restores from bfcache.
  window.addEventListener("pagehide", () => { activeSession().draft = input.value; persist(); });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    try {
      const stored = JSON.parse(sessionStorage.getItem(AGENT_KEY) || "null");
      if (validAgentState(stored)) Object.assign(state, migrateAgentPresentation(stored));
    } catch { agentStorageAvailable = false; }
    agentMemory = state;
    renderSession();
    setOpen(state.open);
  });
  renderSession();
  setOpen(state.open);
}

/** The coverage globe, drawn as SVG so the mockup needs no WebGL or binary art.
    `cells` are deterministic pseudo-random patches; `mode` picks the palette. */
export function coverageGlobe({ size = 900, patches = 7, targeted = true } = {}) {
  const cx = size / 2, cy = size / 2, r = size * 0.46;
  let seed = 20261108;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const surveyColors = ["#ff2e63", "#8592ff", "#5be3a4", "#ffc35c", "#c78bff"];
  const cells = [];
  for (let p = 0; p < patches; p += 1) {
    const ra = rand() * Math.PI * 2, dec = (rand() - 0.4) * 1.1;
    const spread = 0.16 + rand() * 0.28;
    const color = surveyColors[p % surveyColors.length];
    for (let n = 0; n < 260; n += 1) {
      const t = ra + (rand() - 0.5) * spread, d = dec + (rand() - 0.5) * spread;
      if (d < -Math.PI / 2 || d > Math.PI / 2) continue;
      const x = Math.cos(d) * Math.cos(t), y = Math.sin(d), z = Math.cos(d) * Math.sin(t);
      if (z < -0.35) continue;
      cells.push({ x: cx + x * r, y: cy - y * r, s: 9 + rand() * 7, color, o: 0.1 + rand() * 0.45 });
    }
  }
  const grid = [];
  for (let i = 1; i <= 7; i += 1) grid.push(`<ellipse cx="${cx}" cy="${cy}" rx="${(r * i) / 7}" ry="${(r * i) / 7}" />`);
  for (let i = -2; i <= 2; i += 1) {
    const y = cy + (i * r) / 3;
    const half = Math.sqrt(Math.max(0, r * r - (y - cy) ** 2));
    grid.push(`<line x1="${cx - half}" y1="${y}" x2="${cx + half}" y2="${y}" />`);
  }
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 6;
    grid.push(`<line x1="${cx - Math.cos(a) * r}" y1="${cy - Math.sin(a) * r}" x2="${cx + Math.cos(a) * r}" y2="${cy + Math.sin(a) * r}" />`);
  }
  const target = { x: cx + r * 0.18, y: cy - r * 0.26 };
  return `<svg class="scene" viewBox="0 0 ${size} ${size}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="body" cx="42%" cy="36%" r="70%">
      <stop offset="0%" stop-color="var(--globe-core)" /><stop offset="70%" stop-color="var(--globe-mid)" /><stop offset="100%" stop-color="var(--globe-edge)" />
    </radialGradient>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="78%" stop-color="var(--globe-halo)" stop-opacity="0" />
      <stop offset="96%" stop-color="var(--globe-halo)" stop-opacity=".35" />
      <stop offset="100%" stop-color="var(--globe-halo)" stop-opacity="0" />
    </radialGradient>
    <clipPath id="disc"><circle cx="${cx}" cy="${cy}" r="${r}" /></clipPath>
    <filter id="soft"><feGaussianBlur stdDeviation=".6" /></filter>
  </defs>
  <circle cx="${cx}" cy="${cy}" r="${r * 1.1}" fill="url(#halo)" />
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#body)" />
  <g clip-path="url(#disc)" fill="none" stroke="var(--globe-grid)" stroke-width=".7" opacity=".55">${grid.join("")}</g>
  <g clip-path="url(#disc)" filter="url(#soft)">
    ${cells.map((c) => `<rect x="${c.x.toFixed(1)}" y="${c.y.toFixed(1)}" width="${c.s.toFixed(1)}" height="${c.s.toFixed(1)}" fill="${c.color}" opacity="${c.o.toFixed(2)}" transform="rotate(18 ${c.x.toFixed(1)} ${c.y.toFixed(1)})" />`).join("\n    ")}
  </g>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--globe-limb)" stroke-width="1.4" opacity=".8" />
  ${targeted ? `<g stroke="var(--hot)" fill="none" stroke-width="1.5">
    <rect x="${target.x - 26}" y="${target.y - 22}" width="52" height="44" opacity=".9" />
    <line x1="${target.x - 40}" y1="${target.y}" x2="${target.x - 30}" y2="${target.y}" />
    <line x1="${target.x + 30}" y1="${target.y}" x2="${target.x + 40}" y2="${target.y}" />
    <line x1="${target.x}" y1="${target.y - 34}" x2="${target.x}" y2="${target.y - 26}" />
    <line x1="${target.x}" y1="${target.y + 26}" x2="${target.x}" y2="${target.y + 34}" />
  </g>` : ""}
</svg>`;
}

/** Star/scanline backdrop tokens used by the stage. */
export const sceneTokens = `
:root[data-theme="dark"]{--globe-core:#1b1640;--globe-mid:#0d0b26;--globe-edge:#04030f;--globe-halo:#8592ff;--globe-grid:rgba(160,168,255,.5);--globe-limb:rgba(133,146,255,.5)}
:root[data-theme="light"]{--globe-core:#fbfbff;--globe-mid:#eef0f8;--globe-edge:#dfe3ef;--globe-halo:#2c3792;--globe-grid:rgba(44,55,146,.35);--globe-limb:rgba(44,55,146,.3)}
`;
const style = document.createElement("style");
style.textContent = sceneTokens;
document.head.append(style);
