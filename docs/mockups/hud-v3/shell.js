/* Workspace v3 HUD mockup — shared shell pieces (top bar, frame, footer, Agent).
   applyChrome(pageKey) mounts the global Agent on all seven pages. */

const PAGES = [
  ["packages", "公开资源集"],
  ["connectors", "连接器"],
  ["catalog", "用户资产"],
  ["layers", "数据覆盖"],
  ["workflow", "数据生产"],
  ["system", "系统配置"],
];

const ICONS = {
  sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.2 5.2l1.9 1.9M16.9 16.9l1.9 1.9M18.8 5.2l-1.9 1.9M7.1 16.9l-1.9 1.9"/></svg>',
  sliders: '<svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><path d="M4 5v5h5"/><path d="M4.7 14a8 8 0 1 0 1.6-7.2L4 10"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h9a7 7 0 0 1 0 14h-1"/></svg>',
  expand: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 15v5h-5M15 4h5v5M9 20H4v-5"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 3V6a2 2 0 0 1 2-2Z"/><path d="M7 9h10M7 13h6"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  layers: '<svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7.5 11 12 15.5 16.5 11"/><path d="M4 19h16"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 4 5.3 4 8.5s-1.4 6.1-4 8.5c-2.6-2.4-4-5.3-4-8.5s1.4-6.1 4-8.5Z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-.8 4.3"/><path d="M20 5v6h-6"/></svg>',
};

export const icon = (name) => ICONS[name] ?? "";

/** Return the top bar markup for a page key. */
export function topbar(page) {
  const nav = PAGES.map(([key, label]) =>
    `<a href="${key}.html" data-page="${key}">${label}</a>`).join("");
  return `<header class="top">
  <a class="brand" href="index.html">
    <img data-logo alt="Astro Survey Atlas Workspace" width="72" height="30" />
    <span><strong>Astro Survey Atlas</strong><small>ASA · 用户数据工作区</small></span>
  </a>
  <span class="mode-marker"><i></i>WORKSPACE</span>
  <nav class="nav">${nav}</nav>
  <span class="statechip live"><i></i>API ONLINE</span>
  <a class="statechip" data-theme-toggle href="#">◐ NIGHT</a>
</header>`;
}

/** Persistent, full-width Agent layer. IDs mirror the viewer for design handoff.
    This is local interaction markup only; no provider or tool is connected. */
export function agentDock() {
  return `<aside id="workspace-agent" class="agent-dock" aria-label="全局 Workspace Agent">
  <section id="agent-panel" class="agent-panel" hidden aria-labelledby="agent-title">
    <header class="agent-heading">
      <div class="agent-heading-copy"><span class="agent-kicker">WORKSPACE AGENT / CONVERSATION</span><h2 id="agent-title">围绕工作区，继续对话</h2></div>
      <div class="agent-heading-actions">
        <label class="sr-only" for="agent-session-select">Agent 会话（仅本地预览）</label>
        <select id="agent-session-select" class="sel"></select>
        <button id="agent-new-session" class="btn sm" type="button">${icon("plus")}新建会话</button>
        <button id="agent-collapse" class="btn sm ghost" type="button" aria-controls="agent-panel" aria-label="收起对话" title="收起对话">收起 <span aria-hidden="true">↓</span></button>
      </div>
    </header>
    <div class="agent-context-line">
      <span id="agent-current-context" class="agent-current-context"></span>
      <div id="agent-attachment" class="agent-attachment" hidden><span id="agent-attachment-label"></span><button id="agent-context-remove" type="button" aria-label="取消附加上下文" title="取消附加上下文">×</button></div>
    </div>
    <div id="agent-messages" class="agent-messages scroll" role="log" aria-label="Agent 对话记录（本地演示）" aria-live="polite" aria-relevant="additions" tabindex="0"></div>
    <div class="agent-meta"><span>交互预览 · 未连接模型 / 不会执行操作</span><span id="agent-storage-note">仅本标签页暂存</span></div>
  </section>
  <form id="agent-collapsed-form" class="agent-composer">
    <button id="agent-open" class="agent-strip-button agent-toggle" type="button" aria-label="展开对话" title="展开对话" aria-expanded="false" aria-controls="agent-panel">${icon("chat")}<span class="sr-only">展开对话</span><b class="sr-only" aria-hidden="true">↑</b></button>
    <button id="agent-collapsed-attach" class="agent-strip-button agent-attach" type="button" aria-label="附加上下文" title="附加上下文" aria-pressed="false">${icon("plus")}<span class="sr-only">附加上下文</span></button>
    <label class="sr-only" for="agent-collapsed-input">与 Workspace Agent 沟通</label>
    <input id="agent-collapsed-input" type="text" maxlength="2000" autocomplete="off" placeholder="需要时，与 Agent 沟通…" aria-describedby="agent-preview-note" />
    <button id="agent-send" class="agent-strip-button" type="submit" aria-label="发送消息（仅本地预览）" title="发送消息（仅本地预览）">${icon("send")}</button>
  </form>
  <p id="agent-preview-note" class="sr-only">本地预览未连接模型，不会执行操作。</p>
  <p id="agent-feedback" class="sr-only" role="status"></p>
</aside>`;
}

/** Screen-corner frame marks. */
export const frame = '<i class="frame-c tl"></i><i class="frame-c tr"></i><i class="frame-c bl"></i><i class="frame-c br"></i>';

/** The review label shown on every mockup page. */
export const note = '<div class="mock-note">MOCKUP · 静态设计稿 · 未接入真实数据</div>';

/** Bottom status strip shared by the data pages. */
export function footer(left, right) {
  return `<footer class="foot"><span>${left}</span><b>${right}</b></footer>`;
}
