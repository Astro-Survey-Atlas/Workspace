import { formatDataBytes, formatDataFiles } from "./data-amount";
import type { ConnectorKind, ConnectorPublicRecord, ConnectorRegistrationInput, ConnectorStatus } from "../../src/connectors";
import type { DataAssetRecord } from "../../src/data-catalog";
import type { SurveyCard, SurveyRecord } from "../../src/survey-registry";
import { createIcons, Pencil, Play, ScrollText, SearchCheck, Trash2 } from "lucide";

import { workspaceApi, type ConnectorScanRun, type ScanTaskLogs, type WorkspaceCapabilities } from "./api";
import type { DataAmount, DataStatisticsView } from "../../src/data-statistics-types";
import { showContextMenu, type ContextMenuAction } from "./context-menu";
import { notifyWorkspace } from "./notifications";

export interface ConnectorMetrics {
  total: number;
  s3: number;
  local: number;
  jdbc: number;
  kinds: number;
  scans: number;
  ready: number;
  draft: number;
  error: number;
  disabled: number;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing required element: ${id}`);
  return element as T;
}

function field(form: HTMLFormElement, name: string): string {
  return String(new FormData(form).get(name) ?? "").trim();
}

const KIND_LABELS: Record<ConnectorKind, string> = { s3: "S3 / OSS", local: "本地路径", jdbc: "JDBC 数据库" };
const STATUS_LABELS: Record<ConnectorStatus, string> = { draft: "未检测", ready: "可用", disabled: "已停用" };
const RUN_STATUS_LABELS: Record<ConnectorScanRun["status"], string> = { queued: "排队中", running: "执行中", succeeded: "成功", failed: "失败", paused: "已暂停", cancelled: "已取消" };
const SENSITIVE_CONFIG_KEY = /(auth|credential|secret|password|passphrase|token|access.?key|api.?key|private.?key|session|user(name)?)/i;

type ConnectorView = "list" | "history" | "statistics";


function connectorLocation(record: ConnectorPublicRecord): string { return record.displayPath; }

type EffectiveStatus = "ready" | "draft" | "error" | "disabled";

/** Single source of truth for list pills, filters and counts: the latest check wins over the stored status. */
function effectiveStatus(record: ConnectorPublicRecord): EffectiveStatus {
  return record.lastCheck?.status === "ok" ? "ready" : record.lastCheck?.status === "failed" ? "error" : record.status;
}

const KIND_TAG_LABELS: Record<ConnectorKind, string> = { s3: "S3 / OSS", local: "LOCAL", jdbc: "JDBC" };
const KIND_TAG_TONES: Record<ConnectorKind, string> = { s3: "ind", local: "warn", jdbc: "" };
const KIND_COLORS: Record<ConnectorKind, string> = { s3: "#5be3a4", local: "#ffc35c", jdbc: "#c78bff" };
const STATUS_COLORS: Record<EffectiveStatus, string> = { ready: "#5be3a4", draft: "#8d90b8", error: "#ff2e63", disabled: "#8d90b8" };
const EFFECTIVE_STATUS_LABELS: Record<EffectiveStatus, string> = { ready: "可用", draft: "未检测", error: "异常", disabled: "已停用" };
const STATUS_TAG_TONES: Record<EffectiveStatus, string> = { ready: "ok", draft: "", error: "hot", disabled: "" };

function formatCheckTime(value: string | undefined): string {
  if (!value) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusPill(record: ConnectorPublicRecord): HTMLSpanElement {
  const status = document.createElement("span");
  status.className = "connector-status";
  status.dataset.status = effectiveStatus(record);
  status.textContent = record.lastCheck?.status === "ok" ? "连接正常" : record.lastCheck?.status === "failed" ? "检测失败" : STATUS_LABELS[record.status];
  return status;
}

export class ConnectorPanel {
  readonly #onError: (error: unknown) => void;
  readonly #onMetrics: (metrics: ConnectorMetrics) => void;
  #records: ConnectorPublicRecord[] = [];
  #assets: DataAssetRecord[] = [];
  #runs: ConnectorScanRun[] = [];
  #surveys: SurveyCard[] = [];
  #capabilities: WorkspaceCapabilities = { metadataStore: { engine: "sqlite" } };
  #surveyRecords = new Map<string, SurveyRecord>();
  #selectedId: string | null = null;
  #detailOpen = false;
  #selectedRunId: string | null = null;
  #runLogState: { runId: string; loading: boolean; value?: ScanTaskLogs; error?: string } | undefined;
  #runLogRequest = 0;
  #editingId: string | null = null;
  #checkingConnectorId: string | null = null;
  #view: ConnectorView = "list";
  #active = false;
  #runPollTimer: ReturnType<typeof setTimeout> | undefined;
  #statistics?: DataStatisticsView;
  #statisticsPollTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(onError: (error: unknown) => void, onMetrics: (metrics: ConnectorMetrics) => void = () => {}) {
    this.#onError = onError;
    this.#onMetrics = onMetrics;
    const registrationForm = byId<HTMLFormElement>("connector-registration-form");
    (registrationForm.elements.namedItem("kind") as HTMLSelectElement).addEventListener("change", () => this.#renderConfigFieldsFrom(registrationForm, true));
    registrationForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.#register().catch((error) => notifyWorkspace("Connector 登记失败", error instanceof Error ? error.message : String(error), { tone: "error" }));
    });
    byId<HTMLButtonElement>("connector-form-cancel").addEventListener("click", () => this.#closeCreateDialog());
    byId<HTMLButtonElement>("connector-check-form").addEventListener("click", () => void this.#checkRegistrationInput());
    byId<HTMLButtonElement>("connector-new").addEventListener("click", () => this.#openCreateDialog());
    byId<HTMLButtonElement>("connector-dialog-close").addEventListener("click", () => this.#closeCreateDialog());
    byId<HTMLDialogElement>("connector-create-dialog").addEventListener("cancel", () => this.#resetRegistrationForm());
    byId<HTMLInputElement>("connector-search").addEventListener("input", () => this.#render());
    ["connector-kind-filter", "connector-status-filter", "connector-survey-filter"].forEach((id) => {
      byId<HTMLSelectElement>(id).addEventListener("change", () => this.#render());
    });
    byId<HTMLButtonElement>("inspector-close").addEventListener("click", () => {
      if (this.#active && this.#detailOpen) this.#setDetailOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (!this.#active || !this.#detailOpen || event.key !== "Escape" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.querySelector("dialog[open]") || document.querySelector("#coverage-context-menu:not([hidden])")) return;
      this.#setDetailOpen(false);
    });
    document.querySelectorAll<HTMLButtonElement>("[data-connector-view]").forEach((button) => {
      button.addEventListener("click", () => {
        this.#view = button.dataset.connectorView as ConnectorView;
        this.#setDetailOpen(false);
        this.#render();
        if (this.#view === "statistics") void this.#loadStatistics();
        else if (this.#statisticsPollTimer) {
          clearTimeout(this.#statisticsPollTimer);
          this.#statisticsPollTimer = undefined;
        }
      });
    });
    byId<HTMLButtonElement>("connector-statistics-refresh").addEventListener("click", () => void this.#refreshStatistics());
    byId<HTMLInputElement>("connector-run-search").addEventListener("input", () => this.#renderHistory());
    ["connector-run-status-filter", "connector-run-kind-filter"].forEach((id) => {
      byId<HTMLSelectElement>(id).addEventListener("change", () => this.#renderHistory());
    });
    byId<HTMLButtonElement>("scanning-control").addEventListener("click", () => {
      const button = byId<HTMLButtonElement>("scanning-control"); button.disabled = true;
      void workspaceApi.scanning(!this.#capabilities.scanning?.paused).then(scanning => {
        this.#capabilities.scanning = scanning; this.#renderScanning(); this.#render();
      }).catch(error => notifyWorkspace("扫描状态更新失败", String(error), { tone: "error" })).finally(() => { button.disabled = false; });
    });
    const historyList = byId<HTMLElement>("connector-history-list");
    historyList.addEventListener("dblclick", (event) => {
      const target = event.target instanceof Element ? event.target : undefined;
      const row = target?.closest<HTMLElement>(".connector-history-row");
      const run = row?.dataset.runId ? this.#runs.find((candidate) => candidate.id === row.dataset.runId) : undefined;
      if (run) void this.#loadRunLogs(run, true);
    });
    const logDialog = byId<HTMLDialogElement>("connector-run-logs-dialog");
    byId<HTMLButtonElement>("connector-run-logs-dialog-close").addEventListener("click", () => logDialog.close());
    byId<HTMLButtonElement>("connector-run-logs-dialog-dismiss").addEventListener("click", () => logDialog.close());
    logDialog.addEventListener("click", (event) => {
      if (event.target === logDialog) logDialog.close();
    });
    byId("inspector-content").addEventListener("contextmenu", (event) => {
      if (!this.#active) return;
      if ((event.target as HTMLElement).closest("input,textarea,select,[contenteditable='true']")) return;
      const record = this.#records.find((candidate) => candidate.id === this.#selectedId);
      if (record) showContextMenu(event, this.#contextMenuActions(record));
    });
  }

  async activate(selectedId?: string, openDetail = selectedId !== undefined): Promise<void> {
    this.#active = true;
    const [connectorRecords, surveys, runs, capabilities, assets] = await Promise.all([
      workspaceApi.connectors(), workspaceApi.surveys(), workspaceApi.connectorIngestRuns(), workspaceApi.capabilities(),
      workspaceApi.dataAssets().catch(() => []),
    ]);
    this.#records = connectorRecords;
    this.#runs = runs;
    this.#surveys = surveys;
    this.#capabilities = capabilities;
    this.#renderScanning();
    this.#assets = assets;
    this.#updateMetrics(runs);
    const records = await Promise.all(this.#surveys.map((survey) => workspaceApi.survey(survey.id)));
    this.#surveyRecords = new Map(records.map((record) => [record.id, record]));
    this.#populateSurveySelects(byId<HTMLFormElement>("connector-registration-form"), "", "");
    this.#populateSurveyFilter();
    if (selectedId && this.#records.some((record) => record.id === selectedId)) {
      this.#selectedId = selectedId;
      this.#view = "list";
    }
    if (!this.#selectedId || !this.#records.some((record) => record.id === this.#selectedId)) this.#selectedId = this.#records[0]?.id ?? null;
    if (!this.#selectedRunId || !this.#runs.some((run) => run.id === this.#selectedRunId)) {
      this.#selectedRunId = this.#runs[0]?.id ?? null;
      this.#runLogState = undefined;
    }
    this.#resetRegistrationForm();
    this.#setDetailOpen(openDetail && this.#view !== "statistics" && this.#selectedId !== null);
    this.#render();
    if (this.#view === "statistics") void this.#loadStatistics();
  }

  #setDetailOpen(open: boolean): void {
    this.#detailOpen = open;
    document.querySelector(".workspace-shell")?.classList.toggle("connector-detail-open", open);
    if (!open) byId("inspector-panel").classList.remove("mobile-open");
  }

  async refresh(): Promise<void> {
    if (!this.#active) return;
    await this.activate(this.#selectedId ?? undefined, this.#detailOpen);
  }

  select(id: string, openDetail = true): void {
    this.#selectedId = id;
    this.#editingId = null;
    this.#view = "list";
    if (this.#active) { this.#setDetailOpen(openDetail); this.#render(); }
  }

  async testConnector(recordId: string): Promise<void> {
    if (!this.#records.some((record) => record.id === recordId)) throw new Error(`Unknown Connector: ${recordId}`);
    this.#selectedId = recordId;
    this.#editingId = null;
    this.#view = "list";
    this.#setDetailOpen(true);
    this.#render();
    await this.#checkSelected();
  }

  editConnector(recordId: string): void {
    if (!this.#records.some((record) => record.id === recordId)) return;
    this.#selectedId = recordId;
    this.#editingId = recordId;
    this.#view = "list";
    this.#setDetailOpen(true);
    this.#render();
  }

  async removeConnector(recordId: string): Promise<void> {
    if (!this.#records.some((record) => record.id === recordId)) throw new Error(`Unknown Connector: ${recordId}`);
    this.#selectedId = recordId;
    this.#editingId = null;
    this.#view = "list";
    this.#setDetailOpen(true);
    this.#render();
    await this.#remove();
  }

  executeScan(recordId: string): void {
    const record = this.#records.find((candidate) => candidate.id === recordId);
    if (!record) return;
    const reason = this.#scanUnavailableReason(record);
    if (reason) { notifyWorkspace("Connector 暂不可扫描", reason, { tone: "warning" }); return; }
    this.#selectedId = recordId;
    this.#editingId = null;
    this.#view = "list";
    this.#setDetailOpen(true);
    this.#render();
    void this.#executeScan(record, undefined);
  }

  deactivate(): void {
    this.#active = false;
    this.#setDetailOpen(false);
    this.#editingId = null;
    this.#runLogRequest += 1;
    this.#runLogState = undefined;
    this.#closeRunLogsDialog();
    if (this.#runPollTimer) clearTimeout(this.#runPollTimer);
    this.#runPollTimer = undefined;
    if (this.#statisticsPollTimer) clearTimeout(this.#statisticsPollTimer);
    this.#statisticsPollTimer = undefined;
  }

  #renderConfigFieldsFrom(form: HTMLFormElement, requireNewSecret: boolean): void {
    const kind = (form.elements.namedItem("kind") as HTMLSelectElement).value as ConnectorKind;
    form.querySelectorAll<HTMLElement>("[data-config]").forEach((element) => { element.hidden = element.dataset.config !== kind; });
    (form.elements.namedItem("bucket") as HTMLInputElement | null)?.toggleAttribute("required", kind === "s3");
    (form.elements.namedItem("accessKeyId") as HTMLInputElement | null)?.toggleAttribute("required", kind === "s3");
    (form.elements.namedItem("secretAccessKey") as HTMLInputElement | null)?.toggleAttribute("required", kind === "s3" && requireNewSecret);
    (form.elements.namedItem("rootPath") as HTMLInputElement | null)?.toggleAttribute("required", kind === "local");
    (form.elements.namedItem("url") as HTMLInputElement | null)?.toggleAttribute("required", kind === "jdbc");
  }

  #render(): void {
    if (!this.#active) return;
    document.querySelectorAll<HTMLButtonElement>("[data-connector-view]").forEach((button) => {
      const active = button.dataset.connectorView === this.#view;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    byId("connector-list-view").hidden = this.#view !== "list";
    byId("connector-history-view").hidden = this.#view !== "history";
    byId("connector-statistics-view").hidden = this.#view !== "statistics";
    byId("connector-list-search").hidden = this.#view !== "list";
    byId("connector-history-search").hidden = this.#view !== "history";
    const connectorFiltersDisabled = this.#view !== "list";
    byId<HTMLSelectElement>("connector-kind-filter").disabled = connectorFiltersDisabled;
    byId<HTMLSelectElement>("connector-status-filter").disabled = connectorFiltersDisabled;
    byId<HTMLSelectElement>("connector-survey-filter").disabled = connectorFiltersDisabled;
    const connectorFilterDisabledNote = document.querySelector<HTMLElement>(".connector-filter-disabled-note");
    if (connectorFilterDisabledNote) connectorFilterDisabledNote.hidden = !connectorFiltersDisabled;
    const facetCount = document.getElementById("connector-filter-count");
    byId("connector-count").textContent = String(this.#records.length);
    byId("connector-stage-total").textContent = `${this.#records.length} CONNECTORS`;
    this.#renderFilterRows();
    byId("connector-draft-count").textContent = String(this.#records.filter((record) => record.status === "draft").length);
    byId("connector-ready-count").textContent = String(this.#records.filter((record) => effectiveStatus(record) === "ready").length);
    if (this.#view === "statistics") {
      if (facetCount) facetCount.textContent = `${this.#records.length} 个 Connector`;
      this.#renderStatistics(); return;
    }
    if (this.#view === "history") {
      if (facetCount) facetCount.textContent = `${this.#runs.length} 条记录`;
      this.#renderHistory();
      return;
    }
    const records = this.#filteredRecords();
    if (!records.some((record) => record.id === this.#selectedId)) {
      this.#selectedId = records[0]?.id ?? null;
      this.#editingId = null;
      this.#setDetailOpen(false);
    }
    const list = byId("connector-list");
    list.replaceChildren(...records.map((record) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "connector-row";
      row.dataset.connectorId = record.id;
      row.classList.toggle("selected", record.id === this.#selectedId);
      row.addEventListener("click", () => this.select(record.id));
      row.addEventListener("contextmenu", (event) => {
        this.select(record.id, this.#detailOpen);
        showContextMenu(event, this.#contextMenuActions(record));
      });
      const identity = document.createElement("span");
      const name = document.createElement("strong"); name.textContent = record.name;
      const note = document.createElement("small"); note.textContent = record.description;
      identity.append(name, note);
      const location = document.createElement("span"); location.className = "connector-location"; location.textContent = connectorLocation(record); location.title = connectorLocation(record);
      row.title = record.description || record.name;
      const kind = document.createElement("span"); kind.className = `connector-kind tag${KIND_TAG_TONES[record.kind] ? ` ${KIND_TAG_TONES[record.kind]}` : ""}`; kind.dataset.kind = record.kind; kind.textContent = KIND_TAG_LABELS[record.kind]; kind.title = KIND_LABELS[record.kind];
      const scope = document.createElement("span"); scope.className = "connector-scope";
      scope.textContent = record.surveyId || record.releaseId ? `${record.surveyId ?? "--"} · ${record.releaseId ?? "--"}` : "--";
      const checked = document.createElement("span"); checked.className = "connector-checked"; checked.textContent = formatCheckTime(record.lastCheck?.checkedAt);
      if (record.lastCheck?.summary) checked.title = record.lastCheck.summary;
      const effective = effectiveStatus(record);
      const status = statusPill(record);
      status.classList.add("tag");
      if (STATUS_TAG_TONES[effective]) status.classList.add(STATUS_TAG_TONES[effective]);
      status.title = status.textContent ?? "";
      status.replaceChildren(document.createElement("i"), document.createTextNode(EFFECTIVE_STATUS_LABELS[effective]));
      const check = document.createElement("span"); check.className = "connector-row-check"; check.setAttribute("role", "button"); check.tabIndex = 0; check.textContent = "检测"; check.title = "检测此 Connector 的连接";
      const runCheck = (event: Event) => {
        event.stopPropagation();
        event.preventDefault();
        void this.testConnector(record.id).catch((error) => notifyWorkspace("Connector 检测失败", error instanceof Error ? error.message : String(error), { tone: "error" }));
      };
      check.addEventListener("click", runCheck);
      check.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") runCheck(event); });
      row.append(identity, location, kind, scope, status, checked, check);
      return row;
    }));
    const empty = byId("connector-empty");
    empty.hidden = records.length > 0;
    empty.textContent = this.#records.length ? "没有符合当前搜索和筛选条件的 Connector。" : "还没有登记 Connector。";
    if (facetCount) facetCount.textContent = `${records.length} / ${this.#records.length}`;
    byId("connector-visible-count").textContent = `显示 ${records.length} / ${this.#records.length}`;
    this.#renderDetail();
  }

  #renderFilterRows(): void {
    const container = byId("connector-filter-rows");
    const disabled = this.#view !== "list";
    const total = this.#records.length;
    const visible = this.#view === "list" ? this.#filteredRecords().length : total;
    const section = (title: string, count: number, rows: HTMLElement[]) => {
      const heading = document.createElement("div"); heading.className = "sect";
      const output = document.createElement("output"); output.textContent = String(count);
      heading.append(title, output);
      const list = document.createElement("div"); list.className = "rows";
      list.append(...rows);
      return [heading, list];
    };
    const row = (selectId: string, value: string, label: string, meta: string, color: string, active: boolean) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `row connector-filter-row${active ? " on" : ""}`;
      button.style.setProperty("--c", color);
      button.dataset.filter = selectId;
      button.dataset.value = value;
      button.disabled = disabled;
      button.setAttribute("aria-pressed", String(active));
      const box = document.createElement("span"); box.className = "cb"; box.textContent = "✓"; box.setAttribute("aria-hidden", "true");
      const bar = document.createElement("i"); bar.className = "bar"; bar.setAttribute("aria-hidden", "true");
      const copy = document.createElement("span");
      const name = document.createElement("span"); name.className = "nm"; name.textContent = label;
      const mt = document.createElement("span"); mt.className = "mt"; mt.textContent = meta;
      copy.append(name, mt);
      button.append(box, bar, copy);
      button.addEventListener("click", () => {
        const select = byId<HTMLSelectElement>(selectId);
        select.value = active && value !== "all" ? "all" : value;
        select.dispatchEvent(new Event("change"));
      });
      return button;
    };
    const kindValue = byId<HTMLSelectElement>("connector-kind-filter").value;
    const statusValue = byId<HTMLSelectElement>("connector-status-filter").value;
    const surveyValue = byId<HTMLSelectElement>("connector-survey-filter").value;
    const kinds = (["s3", "local", "jdbc"] as const).map((kind) => row("connector-kind-filter", kind, KIND_LABELS[kind], String(this.#records.filter((record) => record.kind === kind).length), KIND_COLORS[kind], kindValue === kind));
    const statuses = (["ready", "draft", "error", "disabled"] as const).flatMap((status) => {
      const count = this.#records.filter((record) => effectiveStatus(record) === status).length;
      return count > 0 || statusValue === status ? [row("connector-status-filter", status, EFFECTIVE_STATUS_LABELS[status], String(count), STATUS_COLORS[status], statusValue === status)] : [];
    });
    const surveySelect = byId<HTMLSelectElement>("connector-survey-filter");
    const surveys = [...surveySelect.options].filter((option) => option.value !== "all").flatMap((option) => {
      const count = this.#records.filter((record) => option.value === "unassigned" ? !record.surveyId : record.surveyId === option.value).length;
      return count > 0 || surveyValue === option.value ? [row("connector-survey-filter", option.value, option.text, String(count), "#8592ff", surveyValue === option.value)] : [];
    });
    container.replaceChildren(
      ...section("类型", kinds.length, [row("connector-kind-filter", "all", "全部类型", `${visible} / ${total}`, "#8592ff", kindValue === "all"), ...kinds]),
      ...section("连接状态", statuses.length, statuses),
    );
    byId("connector-survey-rows").replaceChildren(...(surveys.length ? section("巡天", surveys.length, surveys) : []));
  }

  async #loadStatistics(): Promise<void> {
    if (!this.#active || this.#view !== "statistics") return;
    try {
      const [statistics, runs] = await Promise.all([workspaceApi.dataStatistics(), workspaceApi.connectorIngestRuns()]);
      this.#statistics = statistics;
      this.#runs = runs;
      this.#renderStatistics();
      if (this.#statistics.refresh?.status === "running" || runs.some((run) => run.status === "queued" || run.status === "running")) this.#scheduleStatisticsPoll();
    } catch (error) { this.#onError(error); }
  }

  async #refreshStatistics(): Promise<void> {
    const button = byId<HTMLButtonElement>("connector-statistics-refresh");
    button.disabled = true;
    try {
      await workspaceApi.refreshDataStatistics();
      await this.#loadStatistics();
      this.#scheduleStatisticsPoll();
    } catch (error) { this.#onError(error); }
    finally { button.disabled = false; }
  }

  #scheduleStatisticsPoll(): void {
    if (this.#statisticsPollTimer) clearTimeout(this.#statisticsPollTimer);
    this.#statisticsPollTimer = setTimeout(() => { this.#statisticsPollTimer = undefined; void this.#loadStatistics(); }, 10_000);
  }

  #renderStatistics(): void {
    if (!this.#active || this.#view !== "statistics") return;
    const view = this.#statistics;
    const status = byId("connector-statistics-status");
    if (!view) { status.hidden = false; status.textContent = "正在读取已保存的统计快照…"; return; }
    const refresh = view.refresh;
    status.hidden = !(refresh?.status === "running" || refresh?.status === "partial" || refresh?.status === "failed" || refresh?.status === "succeeded");
    status.title = "显示最近一次手动统计和成功扫描快照。";
    status.textContent = refresh?.status === "running" ? `${refresh.phase} · ${refresh.processedFiles.toLocaleString()} 个文件 · ${refresh.completedConnectors}/${refresh.totalConnectors} 个 Connector` : refresh?.status === "partial" ? `${refresh.phase} · ${refresh.errors.length} 个来源需要检查` : refresh?.status === "failed" ? refresh.phase : refresh?.status === "succeeded" ? `${refresh.phase} · ${new Date(refresh.updatedAt).toLocaleString()}` : "显示最近一次手动统计和成功扫描快照。";
    const summary = byId("connector-statistics-summary");
    const metrics: Array<[string, string, string]> = [
      ["可访问数据总量", formatDataBytes(view.accessible), formatDataFiles(view.accessible)],
      ["当前已扫描数据量", formatDataBytes(view.scanned), formatDataFiles(view.scanned)],
      ["累计扫描数据量", formatDataBytes(view.cumulativeScanned), `${formatDataFiles(view.cumulativeScanned)}`],
      ["用户资产", `${view.assetCount} 个`, `关联 ${view.connectorCount} 个 Connector`],
    ];
    summary.replaceChildren(...metrics.map(([label, count, bytes]) => {
      const item = document.createElement("article"); item.className = "connector-statistic-metric";
      const title = document.createElement("span"); title.textContent = label;
      const main = document.createElement("strong"); main.textContent = count;
      const detail = document.createElement("small"); detail.textContent = bytes;
      if (label === "累计扫描数据量") item.title = "按源文件大小累计，重试不重复计数";
      item.append(title, main, detail); return item;
    }));
    const list = byId("connector-statistics-list");
    list.replaceChildren(...view.connectors.map(connector => {
      const row = document.createElement("article"); row.className = "connector-statistics-row";
      const identity = document.createElement("div"); const name = document.createElement("strong"); name.textContent = connector.name;
      const detail = document.createElement("small"); detail.textContent = `${connector.kind.toUpperCase()} · ${connector.assetCount} 个关联资产${connector.error ? ` · ${connector.error}` : ""}`; identity.append(name, detail);
      const accessible = document.createElement("div"); accessible.dataset.label = "可访问"; accessible.textContent = `${formatDataBytes(connector.accessible)} · ${formatDataFiles(connector.accessible)}`;
      const scanned = document.createElement("div"); scanned.dataset.label = "已扫描"; scanned.textContent = `${formatDataBytes(connector.scanned)} · ${formatDataFiles(connector.scanned)}`;
      row.append(identity, accessible, scanned); return row;
    }));
  }

  #updateMetrics(runs: ConnectorScanRun[]): void {
    this.#onMetrics({
      total: this.#records.length,
      s3: this.#records.filter((record) => record.kind === "s3").length,
      local: this.#records.filter((record) => record.kind === "local").length,
      jdbc: this.#records.filter((record) => record.kind === "jdbc").length,
      kinds: (["s3", "local", "jdbc"] as const).filter((kind) => this.#records.some((record) => record.kind === kind)).length,
      scans: runs.length,
      ready: this.#records.filter((record) => effectiveStatus(record) === "ready").length,
      draft: this.#records.filter((record) => effectiveStatus(record) === "draft").length,
      error: this.#records.filter((record) => effectiveStatus(record) === "error").length,
      disabled: this.#records.filter((record) => effectiveStatus(record) === "disabled").length,
    });
  }

  #connectorForRun(run: ConnectorScanRun): ConnectorPublicRecord | undefined {
    return this.#records.find((record) => record.id === run.connectorId || record.locationKey === run.locationKey);
  }

  #runConnectorKind(run: ConnectorScanRun): ConnectorKind | undefined {
    return run.connectorKind ?? this.#connectorForRun(run)?.kind;
  }

  #runExecutor(run: ConnectorScanRun): string {
    return run.executor ?? "历史记录";
  }

  #filteredRuns(): ConnectorScanRun[] {
    const query = byId<HTMLInputElement>("connector-run-search").value.trim().toLocaleLowerCase();
    const status = byId<HTMLSelectElement>("connector-run-status-filter").value;
    const kind = byId<HTMLSelectElement>("connector-run-kind-filter").value;
    return this.#runs.filter((run) => {
      if (run.parentRunId && !query) return false;
      const connector = this.#connectorForRun(run);
      const runKind = this.#runConnectorKind(run);
      if (status !== "all" && run.status !== status) return false;
      if (kind !== "all" && runKind !== kind) return false;
      if (!query) return true;
      return [run.id, run.jobId, run.batchId, run.assetId, run.assetName, ...(run.assetIds ?? []), run.target?.uri, run.sourcePath, run.esIndex, run.error, run.connectorName, connector?.name, connector?.displayPath, runKind, this.#runExecutor(run)]
        .filter(Boolean).join(" ").toLocaleLowerCase().includes(query);
    });
  }

  #renderHistory(): void {
    if (!this.#active || this.#view !== "history") return;
    const runs = this.#filteredRuns();
    if (!runs.some((run) => run.id === this.#selectedRunId)) {
      this.#selectedRunId = runs[0]?.id ?? null;
      this.#runLogRequest += 1;
      this.#runLogState = undefined;
    }
    byId("connector-run-filter-count").textContent = `${runs.length} / ${this.#runs.length}`;
    const list = byId("connector-history-list");
    list.replaceChildren(...runs.map((run) => this.#historyRow(run)));
    const empty = byId("connector-history-empty");
    empty.hidden = runs.length > 0;
    empty.textContent = this.#runs.length ? "没有符合当前筛选条件的扫描记录。" : "还没有扫描记录。";
    this.#renderRunDetail();
  }

  #historyRow(run: ConnectorScanRun): HTMLElement {
    const connector = this.#connectorForRun(run);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "connector-history-row";
    row.dataset.runId = run.id;
    row.title = "双击查看任务日志";
    row.dataset.status = run.status;
    row.classList.toggle("selected", run.id === this.#selectedRunId);
    row.addEventListener("click", () => {
      if (this.#selectedRunId !== run.id) {
        this.#runLogRequest += 1;
        this.#runLogState = undefined;
        this.#closeRunLogsDialog();
      }
      this.#selectedRunId = run.id;
      byId("connector-history-list").querySelectorAll<HTMLElement>(".connector-history-row").forEach((candidate) => {
        candidate.classList.toggle("selected", candidate.dataset.runId === run.id);
      });
      this.#setDetailOpen(true);
      this.#renderRunDetail();
    });
    const identity = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = run.jobId ?? run.batchId ?? run.id;
    const asset = document.createElement("small");
    asset.textContent = run.assetName ?? run.assetIds?.join(" / ") ?? run.assetId ?? "未关联资产";
    identity.append(title, asset);
    const connectorName = document.createElement("span");
    connectorName.textContent = run.connectorName ?? connector?.name ?? "Connector 已删除";
    const executor = document.createElement("span");
    executor.textContent = this.#runExecutor(run);
    const status = document.createElement("span");
    status.className = "connector-run-status";
    status.dataset.status = run.status;
    status.textContent = RUN_STATUS_LABELS[run.status];
    const started = document.createElement("time");
    started.dateTime = run.startedAt ?? "";
    started.textContent = this.#formatDateTime(run.startedAt);
    const progress = document.createElement("span");
    progress.className = "item-progress";
    progress.dataset.status = run.status;
    progress.dataset.mode = run.status === "queued" || run.status === "running" ? "indeterminate" : run.status === "succeeded" ? "complete" : "failed";
    progress.setAttribute("aria-label", run.status === "queued" ? "扫描任务排队中" : run.status === "running" ? "扫描任务运行中" : run.status === "succeeded" ? "扫描任务已成功完成" : "扫描任务失败");
    row.append(identity, connectorName, executor, status, started, progress);
    return row;
  }

  #filteredRecords(): ConnectorPublicRecord[] {
    const query = byId<HTMLInputElement>("connector-search").value.trim().toLocaleLowerCase();
    const kind = byId<HTMLSelectElement>("connector-kind-filter").value;
    const status = byId<HTMLSelectElement>("connector-status-filter").value;
    const survey = byId<HTMLSelectElement>("connector-survey-filter").value;
    return this.#records.filter((record) => {
      if (kind !== "all" && record.kind !== kind) return false;
      if (status !== "all" && effectiveStatus(record) !== status) return false;
      if (survey !== "all" && (survey === "unassigned" ? Boolean(record.surveyId) : record.surveyId !== survey)) return false;
      if (!query) return true;
      const config = Object.entries(record.config)
        .filter(([key]) => !SENSITIVE_CONFIG_KEY.test(key))
        .flatMap(([key, value]) => [key, value
          .replace(/\/\/[^/@\s]+@/g, "//")
          .replace(/([?;&](?:auth|credential|secret|password|passphrase|token|access.?key|api.?key|private.?key|session|user(?:name)?)=)[^&;\s]*/gi, "$1")]);
      const assetSearchTerms = this.#linkedAssets(record).flatMap((asset) => [asset.name, asset.surveyId, asset.releaseId, asset.product, asset.sourceRelativePath]);
      const searchable = [record.id, record.name, record.description, record.kind, record.status, record.displayPath, record.surveyId, record.releaseId, record.locationKey, ...config, ...assetSearchTerms]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase();
      return searchable.includes(query);
    });
  }

  #populateSurveyFilter(): void {
    const select = byId<HTMLSelectElement>("connector-survey-filter");
    const selected = select.value || "all";
    select.replaceChildren(new Option("全部巡天", "all"), new Option("未标注巡天", "unassigned"));
    this.#surveys.forEach((survey) => select.append(new Option(survey.name, survey.id)));
    const known = new Set(this.#surveys.map((survey) => survey.id));
    for (const surveyId of this.#records.map((record) => record.surveyId).filter((value): value is string => Boolean(value))) {
      if (!known.has(surveyId)) {
        known.add(surveyId);
        select.append(new Option(`${surveyId}（本地标签）`, surveyId));
      }
    }
    select.value = [...select.options].some((option) => option.value === selected) ? selected : "all";
  }

  #openCreateDialog(): void {
    this.#resetRegistrationForm();
    const dialog = byId<HTMLDialogElement>("connector-create-dialog");
    if (!dialog.open) dialog.showModal();
  }

  #closeCreateDialog(): void {
    this.#resetRegistrationForm();
    const dialog = byId<HTMLDialogElement>("connector-create-dialog");
    if (dialog.open) dialog.close();
  }

  #populateSurveySelects(form: HTMLFormElement, selectedSurveyId: string, selectedReleaseId: string): void {
    const surveySelect = form.elements.namedItem("surveyId") as HTMLSelectElement | null;
    const releaseSelect = form.elements.namedItem("releaseId") as HTMLSelectElement | null;
    if (!surveySelect || !releaseSelect) return;
    const previousSurvey = selectedSurveyId || surveySelect.value;
    surveySelect.replaceChildren(new Option("未设置巡天标签", ""));
    this.#surveys.forEach((survey) => surveySelect.append(new Option(survey.name, survey.id)));
    const registeredSurvey = this.#surveys.some((survey) => survey.id === previousSurvey);
    if (previousSurvey && !registeredSurvey) surveySelect.append(new Option(`${previousSurvey}（本地标签）`, previousSurvey));
    surveySelect.value = this.#surveys.some((survey) => survey.id === previousSurvey) ? previousSurvey : "";
    if (previousSurvey && !registeredSurvey) surveySelect.value = previousSurvey;
    const survey = this.#surveyRecords.get(surveySelect.value);
    const previousRelease = selectedReleaseId || releaseSelect.value;
    releaseSelect.replaceChildren(new Option("未设置发布标签", ""));
    survey?.releases.forEach((release) => releaseSelect.append(new Option(release.label, release.id)));
    const registeredRelease = Boolean(survey?.releases.some((release) => release.id === previousRelease));
    if (previousRelease && !registeredRelease) releaseSelect.append(new Option(`${previousRelease}（本地标签）`, previousRelease));
    releaseSelect.value = previousRelease && [...releaseSelect.options].some((option) => option.value === previousRelease) ? previousRelease : "";
    surveySelect.onchange = () => this.#populateSurveySelects(form, surveySelect.value, "");
  }

  #renderDetail(): void {
    const record = this.#records.find((candidate) => candidate.id === this.#selectedId);
    const empty = byId("inspector-empty");
    const content = byId("inspector-content");
    byId("inspector-kicker").textContent = this.#editingId ? "EDIT CONNECTOR" : "CONNECTOR DETAIL";
    if (!record) {
      empty.hidden = false; content.hidden = true; content.replaceChildren();
      byId("connector-detail").hidden = true;
      return;
    }
    empty.hidden = true; content.hidden = false;
    const root = document.createElement("div"); root.className = "connector-inspector-detail";
    if (this.#editingId === record.id) root.append(this.#editForm(record));
    else root.append(...this.#detailView(record));
    content.replaceChildren(root);
    if (this.#editingId !== record.id) createIcons({ icons: { Pencil, Play, ScrollText, SearchCheck, Trash2 }, attrs: { "aria-hidden": "true" } });
  }

  #detailView(record: ConnectorPublicRecord): HTMLElement[] {
    const header = document.createElement("div"); header.className = "connector-detail-header";
    const heading = document.createElement("h2"); heading.textContent = record.name;
    const actions = document.createElement("div"); actions.className = "connector-icon-actions";
    const checkButton = this.#iconButton("检测连接", "search-check", () => void this.#checkSelected(checkButton));
    const editButton = this.#iconButton("编辑配置", "pencil", () => { this.#editingId = record.id; this.#renderDetail(); });
    const deleteButton = this.#iconButton("删除 Connector", "trash-2", () => void this.removeConnector(record.id).catch((error) => notifyWorkspace("Connector 删除失败", error instanceof Error ? error.message : String(error), { tone: "error" })), "danger");
    actions.append(checkButton, editButton, deleteButton);
    header.append(heading, actions);
    const pathValue = document.createElement("code"); pathValue.className = "connector-detail-path"; pathValue.textContent = connectorLocation(record);
    const description = document.createElement("p"); description.className = "catalog-detail-copy"; description.textContent = record.description;
    const summary = document.createElement("dl");
    const rows: Array<[string, string]> = [["类型", KIND_LABELS[record.kind]], ["连接状态", statusPill(record).textContent ?? STATUS_LABELS[record.status]], ["巡天标签", record.surveyId ?? "未设置"], ["发布标签", record.releaseId ?? "未设置"]];
    const linkedAssets = this.#linkedAssets(record);
    linkedAssets.forEach((asset, index) => {
      rows.push([linkedAssets.length === 1 ? "关联资产" : `关联资产 ${index + 1}`, `${asset.name} · ${asset.surveyId ?? "未标注巡天"}/${asset.releaseId ?? "未标注发布"} · ${asset.product}`]);
      rows.push([linkedAssets.length === 1 ? "扫描子目录" : `资产 ${index + 1} 扫描子目录`, asset.sourceRelativePath ?? "Connector 根目录"]);
    });
    if (record.kind === "s3") {
      rows.push(["Bucket", record.config.bucket ?? ""], ["Prefix", record.config.prefix || "根目录"], ["Access Key", record.credentials.accessKeyConfigured ? "已配置" : "未配置"], ["Secret Key", record.credentials.secretConfigured ? "••••••••••••" : "未配置"]);
    }
    rows.forEach(([label, value]) => {
      const row = document.createElement("div"); const term = document.createElement("dt"); const detail = document.createElement("dd"); term.textContent = label; detail.textContent = value; row.append(term, detail); summary.append(row);
    });
    const scanCommand = this.#scanCommand(record);
    return [header, pathValue, statusPill(record), description, summary, scanCommand];
  }

  #linkedAssets(record: ConnectorPublicRecord): DataAssetRecord[] {
    return this.#assets.filter((asset) => (asset.connectorIds ?? []).includes(record.id)
      || (asset.connectorLocationKeys ?? []).includes(record.locationKey)
      || [asset.access, ...(asset.accesses ?? [])].some((access) => access.connectorId === record.id || access.uri === record.locationKey));
  }

  #iconButton(label: string, iconName: string, action: () => void, tone = ""): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `icon-button connector-icon-button${tone ? ` ${tone}` : ""}`;
    button.setAttribute("aria-label", label);
    button.title = label;
    const icon = document.createElement("i");
    icon.dataset.lucide = iconName;
    button.append(icon);
    button.addEventListener("click", action);
    return button;
  }

  #renderScanning(): void {
    const paused = this.#capabilities.scanning?.paused;
    const button = byId<HTMLButtonElement>("scanning-control");
    button.textContent = paused ? "扫描已暂停 · 恢复扫描" : "暂停所有扫描";
    const notice = document.getElementById("connector-scanning-notice");
    if (notice) {
      notice.hidden = !paused;
      if (paused) {
        const label = document.createElement("b"); label.textContent = "SCANNING";
        notice.replaceChildren(label, document.createTextNode("扫描已暂停；扫描记录只读。"));
      } else notice.replaceChildren();
    }
    button.title = paused ? "恢复任务接收；单独暂停的任务仍需手动恢复" : "停止接收任务，并在文件批次之间暂停执行";
  }

  #scanUnavailableReason(record: ConnectorPublicRecord): string | undefined {
    if (this.#capabilities.scanning?.paused) return "扫描已暂停；请在扫描记录中恢复全局扫描。";
    if (!this.#capabilities.localScan?.enabled || !this.#capabilities.localScan.configured) return "Workspace 空间索引未配置，当前不能执行扫描。";
    if (record.kind === "jdbc") return "JDBC 扫描执行器尚未接入；当前只能查看配置和历史记录。";
    if (record.status === "disabled") return "Connector 已停用，当前不能执行扫描。";
    if (record.lastCheck?.status !== "ok") return record.kind === "local" ? "请先检测本地目录是否可读。" : "请先检测连接并确认 S3 / OSS 可用。";
    const linked = this.#linkedAssets(record);
    if (!linked.length) return "请先登记并关联一个支持 CSV 或 FITS 的用户资产。";
    if (linked.length > 1) return "此 Connector 关联了多个资产，请从对应资产详情启动扫描。";
    const asset = linked[0]!;
    if (!(asset.scanSpec?.format === "csv" || asset.scanSpec?.format === "fits" || asset.kind === "image" || asset.kind === "cube")) {
      return "关联资产尚未配置 Workspace 支持的 CSV 或 FITS 扫描格式。";
    }
    if (record.kind === "s3" && (!record.credentials.accessKeyConfigured || !record.credentials.secretConfigured)) return "S3 / OSS 凭据不完整，当前不能执行扫描。";
    return undefined;
  }

  #scanCommand(record: ConnectorPublicRecord): HTMLElement {
    const section = document.createElement("section");
    section.className = "connector-scan-command";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "primary-command connector-execute-scan";
    button.setAttribute("aria-label", "执行扫描");
    const icon = document.createElement("i"); icon.dataset.lucide = "play";
    const label = document.createElement("span"); label.textContent = "执行扫描";
    button.append(icon, label);
    const note = document.createElement("p"); note.className = "connector-scan-availability";
    const reason = this.#scanUnavailableReason(record);
    button.disabled = !!reason;
    note.textContent = reason ?? "提交后由扫描进程读取文件；可在扫描记录中暂停和取消。";
    button.addEventListener("click", () => void this.#executeScan(record, button));
    section.append(button, note);
    return section;
  }

  #contextMenuActions(record: ConnectorPublicRecord): ContextMenuAction[] {
    const unavailable = this.#scanUnavailableReason(record);
    return [
      { label: "执行扫描", disabled: Boolean(unavailable), title: unavailable ?? "按当前配置扫描关联资产",
        run: () => this.executeScan(record.id) },
      { label: "测试连接", disabled: this.#checkingConnectorId === record.id, title: "验证 Connector 端点、路径和已保存凭据",
        run: () => { void this.testConnector(record.id); } },
      { label: "编辑配置", title: "修改 Connector 名称、路径和凭据", run: () => this.editConnector(record.id) },
      { label: "删除 Connector", title: "删除此 Connector 及其本地引用", run: () => this.removeConnector(record.id) },
    ];
  }

  async #executeScan(record: ConnectorPublicRecord, button: HTMLButtonElement | undefined): Promise<void> {
    if (button) button.disabled = true;
    notifyWorkspace("正在提交 Workspace 扫描", `${record.name} · 使用已保存的 Connector 配置`, { tone: "info" });
    try {
      const submitted = await workspaceApi.executeConnectorScan(record.id);
      this.#runs = await workspaceApi.connectorIngestRuns();
      this.#selectedRunId = submitted.id ?? this.#runs[0]?.id ?? null;
      this.#updateMetrics(this.#runs);
      notifyWorkspace("Workspace 扫描已提交", `${record.name} · ${submitted.assetName ?? submitted.assetId ?? "用户资产"}`, { tone: "success" });
    } catch (error) {
      if (button) button.disabled = false;
      notifyWorkspace("覆盖扫描任务提交失败", error instanceof Error ? error.message : String(error), { tone: "error" });
    }
  }

  #editForm(record: ConnectorPublicRecord): HTMLFormElement {
    const form = document.createElement("form"); form.className = "connector-inline-editor";
    form.innerHTML = `<label class="connector-edit-title"><span>名称</span><input name="name" class="field-input" maxlength="120" required></label><label><span>说明</span><textarea name="description" class="field-input" maxlength="500" rows="3"></textarea></label><div class="connector-config-grid"><label><span>类型</span><select name="kind" class="field-input"><option value="s3">S3 / OSS</option><option value="local">本地路径</option><option value="jdbc">JDBC 数据库</option></select></label><label><span>状态</span><select name="status" class="field-input"><option value="draft">草稿</option><option value="ready">可用</option><option value="disabled">停用</option></select></label><label><span>巡天标签</span><select name="surveyId" class="field-input"></select></label><label><span>发布标签</span><select name="releaseId" class="field-input"></select></label></div><div data-config="s3" class="connector-config-grid"><label><span>Endpoint</span><input name="endpoint" class="field-input"></label><label><span>Bucket</span><input name="bucket" class="field-input"></label><label><span>Prefix</span><input name="prefix" class="field-input"></label><label><span>Region</span><input name="region" class="field-input"></label><label><span>Access Key</span><input name="accessKeyId" class="field-input" autocomplete="off" placeholder="已保存；留空保持不变"></label><label><span>Secret Key</span><input name="secretAccessKey" class="field-input" type="password" autocomplete="new-password" placeholder="已保存；留空保持不变"></label></div><div data-config="local" class="connector-config-grid" hidden><label><span>根路径</span><input name="rootPath" class="field-input"></label></div><div data-config="jdbc" class="connector-config-grid" hidden><label><span>JDBC URL</span><input name="url" class="field-input"></label><label><span>Database</span><input name="database" class="field-input"></label><label><span>Schema</span><input name="schema" class="field-input"></label></div><div class="detail-editor-actions"><button class="command-button" type="submit">保存修改</button><button class="command-button secondary" type="button" data-cancel>取消</button></div>`;
    const statusControl = form.elements.namedItem("status");
    if (statusControl instanceof HTMLElement) statusControl.closest("label")?.remove();
    const set = (name: string, value: string) => { const element = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null; if (element) element.value = value; };
    set("name", record.name); set("description", record.description); set("kind", record.kind); set("endpoint", record.config.endpoint ?? ""); set("bucket", record.config.bucket ?? ""); set("prefix", record.config.prefix ?? ""); set("region", record.config.region ?? "us-east-1"); set("accessKeyId", ""); set("rootPath", record.config.rootPath ?? ""); set("url", record.config.url ?? ""); set("database", record.config.database ?? ""); set("schema", record.config.schema ?? "public");
    this.#populateSurveySelects(form, record.surveyId ?? "", record.releaseId ?? "");
    (form.elements.namedItem("kind") as HTMLSelectElement).addEventListener("change", () => this.#renderConfigFieldsFrom(form, false));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      notifyWorkspace("正在保存 Connector 修改", record.name, { tone: "info" });
      void this.#saveEdit(record, form).catch((error) => notifyWorkspace("Connector 修改失败", error instanceof Error ? error.message : String(error), { tone: "error" }));
    });
    form.querySelector("[data-cancel]")?.addEventListener("click", () => { this.#editingId = null; this.#renderDetail(); });
    this.#renderConfigFieldsFrom(form, false);
    return form;
  }

  #inputFromForm(form: HTMLFormElement, preservedStatus?: ConnectorStatus): ConnectorRegistrationInput {
    const kind = field(form, "kind") as ConnectorKind;
    const config: Record<string, string> = kind === "s3" ? { endpoint: field(form, "endpoint"), bucket: field(form, "bucket"), prefix: field(form, "prefix"), region: field(form, "region") } : kind === "local" ? { rootPath: field(form, "rootPath") } : { url: field(form, "url"), database: field(form, "database"), schema: field(form, "schema") };
    const secretAccessKey = field(form, "secretAccessKey");
    return { name: field(form, "name"), description: field(form, "description") || undefined, kind, config, surveyId: field(form, "surveyId") || undefined, releaseId: field(form, "releaseId") || undefined, credentials: kind === "s3" ? { accessKeyId: field(form, "accessKeyId"), ...(secretAccessKey ? { secretAccessKey } : {}) } : undefined, ...(preservedStatus ? { status: preservedStatus } : {}) };
  }

  async #register(): Promise<void> {
    const form = byId<HTMLFormElement>("connector-registration-form");
    if (!form.reportValidity()) { notifyWorkspace("Connector 信息不完整", "请补全当前 Connector 所需字段。", { tone: "warning" }); return; }
    notifyWorkspace("正在保存 Connector", field(form, "name"), { tone: "info" });
    const record = await workspaceApi.registerConnector(this.#inputFromForm(form));
    this.#records = await workspaceApi.connectors(); this.#runs = await workspaceApi.connectorIngestRuns(); this.#updateMetrics(this.#runs); this.#selectedId = record.id; this.#closeCreateDialog(); this.#render();
    notifyWorkspace("Connector 已登记", record.name, { tone: "success" });
  }

  async #saveEdit(record: ConnectorPublicRecord, form: HTMLFormElement): Promise<void> {
    if (!form.reportValidity()) return;
    const updated = await workspaceApi.updateConnector(record.id, this.#inputFromForm(form, record.status));
    this.#records = await workspaceApi.connectors(); this.#runs = await workspaceApi.connectorIngestRuns(); this.#updateMetrics(this.#runs); this.#selectedId = updated.id; this.#editingId = null; this.#render();
    notifyWorkspace("Connector 修改已保存", updated.name, { tone: "success" });
  }

  async #checkSelected(button?: HTMLButtonElement): Promise<void> {
    const id = this.#selectedId;
    if (!id) return;
    this.#checkingConnectorId = id;
    if (button) { button.disabled = true; button.setAttribute("aria-label", "正在检测连接"); button.title = "正在检测连接"; }
    notifyWorkspace("正在检测 Connector", this.#records.find((record) => record.id === id)?.name ?? id, { tone: "info" });
    try {
      const result = await workspaceApi.checkConnector(id);
      this.#records = this.#records.map((record) => record.id === id ? result.connector : record);
      this.#runs = await workspaceApi.connectorIngestRuns();
      this.#updateMetrics(this.#runs);
      this.#render();
      notifyWorkspace("Connector 连接检测完成", result.check.summary, { tone: result.check.status === "ok" ? "success" : "warning" });
    } catch (error) {
      if (button) { button.disabled = false; button.setAttribute("aria-label", "重新检测连接"); button.title = "重新检测连接"; }
      notifyWorkspace("Connector 连接检测失败", error instanceof Error ? error.message : String(error), { tone: "error" });
    } finally {
      this.#checkingConnectorId = null;
    }
  }

  async #checkRegistrationInput(): Promise<void> {
    const form = byId<HTMLFormElement>("connector-registration-form");
    const button = byId<HTMLButtonElement>("connector-check-form");
    if (!form.reportValidity()) { notifyWorkspace("Connector 信息不完整", "请补全路径和凭据后重试。", { tone: "warning" }); return; }
    button.disabled = true; button.textContent = "检测中…";
    notifyWorkspace("正在验证 Connector 配置", field(form, "name") || "新 Connector", { tone: "info" });
    try {
      const check = await workspaceApi.checkConnectorInput(this.#inputFromForm(form));
      notifyWorkspace("Connector 配置检测完成", check.detail ? `${check.summary} · ${check.detail}` : check.summary, { tone: check.status === "ok" ? "success" : "warning" });
    } catch (error) {
      notifyWorkspace("Connector 配置检测失败", error instanceof Error ? error.message : String(error), { tone: "error" });
    } finally {
      button.disabled = false; button.textContent = "检测此配置";
    }
  }

  #formatDateTime(value?: string): string {
    if (!value) return "未记录";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" }).format(date);
  }

  #scheduleRunPoll(): void {
    if (this.#runPollTimer) clearTimeout(this.#runPollTimer);
    this.#runPollTimer = setTimeout(() => {
      this.#runPollTimer = undefined;
      if (!this.#active || this.#view !== "history") return;
      void workspaceApi.connectorIngestRuns().then((runs) => {
        if (!this.#active || this.#view !== "history") return;
        this.#runs = runs;
        this.#updateMetrics(runs);
        this.#renderHistory();
      }).catch((error) => notifyWorkspace("扫描记录刷新失败", error instanceof Error ? error.message : String(error), { tone: "error" }));
    }, 2500);
  }

  #renderRunDetail(): void {
    if (!this.#active || this.#view !== "history") return;
    const run = this.#runs.find((candidate) => candidate.id === this.#selectedRunId);
    const empty = byId("inspector-empty");
    const content = byId("inspector-content");
    byId("inspector-kicker").textContent = "SCAN RUN DETAIL";
    if (!run) {
      empty.hidden = false;
      content.hidden = true;
      content.replaceChildren();
      return;
    }
    const connector = this.#connectorForRun(run);
    const headingRow = document.createElement("div");
    headingRow.className = "connector-run-detail-heading";
    const heading = document.createElement("h2");
    heading.textContent = run.jobId ?? run.batchId ?? run.id;
    const headingActions = document.createElement("div");
    headingActions.className = "connector-run-detail-actions";
    headingActions.append(this.#iconButton("查看任务日志", "scroll-text", () => void this.#loadRunLogs(run, true)));
    if (run.connectorId && run.executor === "workspace") {
      const actions: Array<["pause" | "resume" | "cancel", string]> = run.status === "paused" ? [["resume", "恢复"], ["cancel", "取消"]]
        : ["queued", "running"].includes(run.status) ? [["pause", "暂停"], ["cancel", "取消"]] : [];
      for (const [action, label] of actions) {
        const button = document.createElement("button"); button.type = "button"; button.className = "command-button secondary"; button.textContent = label;
        button.addEventListener("click", () => { button.disabled = true; void workspaceApi.controlScan(run.connectorId!, run.id, action).then(async () => {
          this.#runs = await workspaceApi.connectorIngestRuns(); this.#renderHistory(); this.#renderRunDetail();
        }).catch(error => { button.disabled = false; notifyWorkspace("扫描操作失败", String(error), { tone: "error" }); }); });
        headingActions.append(button);
      }
    }
    if (run.status === "failed" && run.connectorId && !run.parentRunId) {
      const retry = document.createElement("button"); retry.type = "button"; retry.className = "command-button secondary";
      retry.textContent = "重试扫描";
      retry.addEventListener("click", () => {
        retry.disabled = true;
        void workspaceApi.retryConnectorScan(run.connectorId!, run.id).then(async () => {
          this.#runs = await workspaceApi.connectorIngestRuns(); this.#renderHistory(); this.#renderRunDetail();
        }).catch(error => { retry.disabled = false; notifyWorkspace("重试失败", error instanceof Error ? error.message : String(error), { tone: "error" }); });
      });
      headingActions.append(retry);
    }
    headingRow.append(heading, headingActions);
    const status = document.createElement("span");
    status.className = "connector-run-status connector-run-detail-status";
    status.dataset.status = run.status;
    status.textContent = RUN_STATUS_LABELS[run.status];
    const rows: Array<[string, string]> = [
      ["Connector", run.connectorName ?? connector?.name ?? "Connector 已删除"],
      ["类型", this.#runConnectorKind(run) ? KIND_LABELS[this.#runConnectorKind(run)!] : "未注明"],
      ["执行器", this.#runExecutor(run)],
      ["资产", run.assetName ?? run.assetIds?.join(" / ") ?? run.assetId ?? "未关联资产"],
      ["开始时间", this.#formatDateTime(run.startedAt)],
      ["完成时间", this.#formatDateTime(run.completedAt)],
      ["文件数", run.fileCount == null ? "未记录" : String(run.fileCount)],
      ["文档数", run.documentCount == null ? "未记录" : String(run.documentCount)],
      ["源路径", run.target?.uri ?? run.sourcePath ?? "未记录"],
      ["索引", run.esIndex ?? "未记录"],
      ["Batch ID", run.batchId ?? "未记录"],
      ...(run.batchProgress ? [["分片进度", `${run.batchProgress.completed}/${run.batchProgress.total} 已完成 · ${run.batchProgress.active} 运行中 · ${run.batchProgress.failed} 失败`] as [string, string]] : []),
      ...(run.parentRunId ? [["所属批次", run.parentRunId] as [string, string], ["分片", run.partitionId ?? ""] as [string, string]] : []),
    ];
    const metadata = document.createElement("dl");
    rows.forEach(([label, value]) => {
      const row = document.createElement("div");
      const term = document.createElement("dt"); term.textContent = label;
      const detail = document.createElement("dd"); detail.textContent = value;
      row.append(term, detail);
      metadata.append(row);
    });
    const error = document.createElement("p");
    error.className = "connector-run-error";
    error.textContent = run.error ?? "";
    error.hidden = !run.error;
    empty.hidden = true;
    content.hidden = false;
    const children: Node[] = [headingRow, status, metadata, error];
    const logState = this.#runLogState?.runId === run.id ? this.#runLogState : undefined;
    if (logState) {
      const logs = document.createElement("section");
      logs.className = "connector-run-logs";
      const logHeading = document.createElement("div");
      logHeading.className = "connector-run-logs-heading";
      const logTitle = document.createElement("strong");
      logTitle.textContent = "任务日志";
      logHeading.append(logTitle);
      logs.append(logHeading);
      if (logState.loading) {
        const loading = document.createElement("p");
        loading.className = "connector-run-logs-status";
        loading.textContent = "读取任务日志…";
        logs.append(loading);
      } else if (logState.error) {
        const logError = document.createElement("p");
        logError.className = "connector-run-logs-status connector-run-logs-error";
        logError.textContent = logState.error;
        logs.append(logError);
      } else if (logState.value?.status === "available") {
        const output = document.createElement("pre");
        output.className = "connector-run-logs-output";
        output.textContent = logState.value.text || "任务日志为空";
        logs.append(output);
      } else {
        const unavailable = document.createElement("p");
        unavailable.className = "connector-run-logs-status";
        unavailable.textContent = logState.value?.message ?? "任务日志暂不可用";
        logs.append(unavailable);
      }
      children.push(logs);
    }
    content.replaceChildren(...children);
    createIcons({ icons: { ScrollText }, attrs: { "aria-hidden": "true" } });
    const logDialog = byId<HTMLDialogElement>("connector-run-logs-dialog");
    if (logDialog.open) this.#renderRunLogsDialog(run);
    if (this.#runs.some((candidate) => candidate.status === "queued" || candidate.status === "running")) this.#scheduleRunPoll();
  }

  #closeRunLogsDialog(): void {
    const dialog = byId<HTMLDialogElement>("connector-run-logs-dialog");
    if (dialog.open) dialog.close();
  }

  #openRunLogsDialog(run: ConnectorScanRun): void {
    const dialog = byId<HTMLDialogElement>("connector-run-logs-dialog");
    this.#renderRunLogsDialog(run);
    if (!dialog.open) dialog.showModal();
  }

  #renderRunLogsDialog(run: ConnectorScanRun): void {
    const state = this.#runLogState?.runId === run.id ? this.#runLogState : undefined;
    const connector = this.#connectorForRun(run);
    const dialog = byId<HTMLDialogElement>("connector-run-logs-dialog");
    byId("connector-run-logs-dialog-title").textContent = `任务日志 · ${run.jobId ?? run.batchId ?? run.id}`;
    byId("connector-run-logs-dialog-meta").textContent = `${connector?.name ?? run.connectorName ?? "Connector 已删除"} · 运行 ID ${run.id}`;
    const status = byId("connector-run-logs-dialog-status");
    const output = byId<HTMLPreElement>("connector-run-logs-dialog-output");
    status.hidden = false;
    output.hidden = true;
    output.textContent = "";
    if (!state || state.loading) {
      status.className = "connector-run-logs-dialog-status";
      status.textContent = "读取任务日志…";
    } else if (state.error) {
      status.className = "connector-run-logs-dialog-status connector-run-logs-dialog-error";
      status.textContent = state.error;
    } else if (state.value?.status === "available") {
      status.className = "connector-run-logs-dialog-status";
      status.textContent = "Workspace 扫描进程";
      output.textContent = state.value.text || "任务日志为空";
      output.hidden = false;
    } else {
      status.className = "connector-run-logs-dialog-status";
      status.textContent = state.value?.message ?? "任务日志暂不可用";
    }
    dialog.setAttribute("aria-busy", String(Boolean(state?.loading)));
  }

  async #loadRunLogs(run: ConnectorScanRun, openDialog = false): Promise<void> {
    const requestId = ++this.#runLogRequest;
    this.#selectedRunId = run.id;
    this.#runLogState = { runId: run.id, loading: true };
    this.#renderHistory();
    if (openDialog) this.#openRunLogsDialog(run);
    const connector = this.#connectorForRun(run);
    if (!connector) {
      this.#runLogState = { runId: run.id, loading: false, error: "Connector 已删除，无法查询任务日志" };
      this.#renderRunDetail();
      if (openDialog) this.#renderRunLogsDialog(run);
      return;
    }
    try {
      const value = await workspaceApi.connectorRunLogs(connector.id, run.id);
      if (requestId !== this.#runLogRequest || this.#selectedRunId !== run.id) return;
      this.#runLogState = { runId: run.id, loading: false, value };
    } catch (error) {
      if (requestId !== this.#runLogRequest || this.#selectedRunId !== run.id) return;
      this.#runLogState = { runId: run.id, loading: false, error: error instanceof Error ? error.message : String(error) };
    }
    this.#renderRunDetail();
    if (openDialog) this.#renderRunLogsDialog(run);
  }

  #resetRegistrationForm(): void {
    this.#editingId = null;
    const form = byId<HTMLFormElement>("connector-registration-form"); form.reset();
    (form.elements.namedItem("kind") as HTMLSelectElement).value = "s3";
    (form.elements.namedItem("region") as HTMLInputElement).value = "us-east-1";
    (form.elements.namedItem("schema") as HTMLInputElement).value = "public";
    this.#populateSurveySelects(form, "", "");
    this.#renderConfigFieldsFrom(form, true);
  }

  async #remove(): Promise<void> {
    if (!this.#selectedId) return;
    await workspaceApi.deleteConnector(this.#selectedId);
    this.#records = await workspaceApi.connectors(); this.#runs = await workspaceApi.connectorIngestRuns(); this.#updateMetrics(this.#runs); this.#selectedId = this.#records[0]?.id ?? null; this.#resetRegistrationForm(); this.#render();
    notifyWorkspace("Connector 已删除", "连接配置和其 Atlas 本地引用已移除", { tone: "success" });
  }
}
