import type { PublicResourcePackage, ResourceCatalogStatus, ResourcePackageJob, ResourcePackageLoad } from "../../src/resource-packages";
import { workspaceApi } from "./api";
import { showContextMenu, type ContextMenuAction } from "./context-menu";
import { notifyWorkspace } from "./notifications";
import { surveyDisplayColor } from "../../src/survey-colors";

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing required element: ${id}`);
  return element as T;
}

function bytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function equalSets(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

const STATUS_LABELS: Record<PublicResourcePackage["status"], string> = {
  not_installed: "未下载",
  installed: "已下载",
  active: "已应用",
  update_available: "可更新",
};

const STATE_FILTERS = [
  ["all", "全部"],
  ["installed", "已下载"],
  ["active", "已应用"],
  ["update_available", "可更新"],
  ["failed", "失败"],
] as const;
type ResourceStateFilter = (typeof STATE_FILTERS)[number][0];

const FILTERS: Array<[keyof Pick<PublicResourcePackage, "modalities" | "wavelengths" | "productTypes" | "coverageAuthorities">, string]> = [
  ["modalities", "观测类型"],
  ["wavelengths", "波段"],
  ["productTypes", "产品"],
  ["coverageAuthorities", "覆盖来源"],
];

class ResourcePackageNotificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResourcePackageNotificationError";
  }
}

export interface ResourcePackageSelectionCallbacks {
  setDraftReleases: (releaseIds: Iterable<string>) => void;
  remove: () => Promise<void>;
}

export type ResourcePackageSelectedHandler = (
  record: PublicResourcePackage,
  draftReleaseIds: ReadonlySet<string>,
  callbacks: ResourcePackageSelectionCallbacks,
) => void;

export class ResourcePackagePanel {
  readonly #onApplied: (before: PublicResourcePackage[], after: PublicResourcePackage[]) => Promise<void>;
  readonly #onSelected: ResourcePackageSelectedHandler;
  readonly #onSyncRequested: () => void;
  readonly #onError: (error: unknown) => void;
  #records: PublicResourcePackage[] = [];
  #baselineReleases = new Map<string, Set<string>>();
  #draftReleases = new Map<string, Set<string>>();
  #selectedId: string | null = null;
  #jobs = new Map<string, ResourcePackageJob>();
  #filters = new Map<string, Set<string>>();
  #stateFilter: ResourceStateFilter = "all";
  #search = "";
  #busy = false;
  #active = false;
  #catalogStatus: ResourceCatalogStatus | null = null;
  #catalogUnavailableReason = "";

  constructor(
    onApplied: (before: PublicResourcePackage[], after: PublicResourcePackage[]) => Promise<void>,
    onSelected: ResourcePackageSelectedHandler,
    onError: (error: unknown) => void,
    onSyncRequested: () => void,
  ) {
    this.#onApplied = onApplied;
    this.#onSelected = onSelected;
    this.#onError = onError;
    this.#onSyncRequested = onSyncRequested;
    byId("inspector-content").addEventListener("contextmenu", (event) => {
      if (!this.#active) return;
      if ((event.target as HTMLElement).closest("input,textarea,select,[contenteditable='true']")) return;
      const record = this.selectedRecord();
      if (record) showContextMenu(event, this.#contextMenuActions(record));
    });
    byId<HTMLInputElement>("resource-package-search").addEventListener("input", (event) => {
      this.#search = (event.currentTarget as HTMLInputElement).value.trim().toLocaleLowerCase();
      this.#render();
    });
    byId<HTMLButtonElement>("resource-package-filter-clear").addEventListener("click", () => {
      this.#filters.clear();
      this.#stateFilter = "all";
      this.#search = "";
      byId<HTMLInputElement>("resource-package-search").value = "";
      this.#renderFilters();
      this.#render();
    });
    byId("resource-package-state-filters").querySelectorAll<HTMLButtonElement>("[data-resource-state]").forEach((button) => {
      const state = STATE_FILTERS.find(([value]) => value === button.dataset.resourceState)?.[0];
      if (!state) return;
      button.addEventListener("click", () => {
        this.#stateFilter = state;
        this.#render();
      });
    });
    byId<HTMLButtonElement>("resource-package-apply").addEventListener("click", () => {
      void this.#applySelection().catch((error) => {
        if (error instanceof ResourcePackageNotificationError) return;
        this.#onError(error);
      });
    });
    byId<HTMLButtonElement>("inspector-close").addEventListener("click", () => this.#setDetailOpen(false));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.#active && document.querySelector(".workspace-shell.package-detail-open") && !document.querySelector("#coverage-context-menu:not([hidden])")) this.#setDetailOpen(false);
    });
    byId<HTMLButtonElement>("resource-package-sync").addEventListener("click", () => this.#onSyncRequested());
  }

  async activate(): Promise<void> {
    this.#active = true;
    try {
      this.#catalogStatus = await workspaceApi.resourceCatalogConfig();
    } catch (error) {
      this.#catalogStatus = null;
      this.#catalogUnavailableReason = error instanceof Error ? error.message : String(error);
      notifyWorkspace("公开目录状态读取失败", this.#catalogUnavailableReason, { tone: "warning" });
    }
    let packages: PublicResourcePackage[] = [];
    try {
      packages = await workspaceApi.resourcePackages();
      this.#catalogUnavailableReason = "";
    } catch (error) {
      this.#catalogUnavailableReason = error instanceof Error ? error.message : String(error);
      notifyWorkspace("公开资源目录读取失败", this.#catalogUnavailableReason, { tone: "warning" });
    }
    this.#records = packages;
    this.#baselineReleases = this.#releaseMapFromRecords();
    this.#draftReleases = this.#cloneReleaseMap(this.#baselineReleases);
    this.#selectedId ??= this.#records[0]?.id ?? null;
    this.#renderFilters();
    this.#render();
    this.#showSelected();
  }

  async reload(): Promise<void> {
    if (this.#active) await this.activate();
  }

  setCatalogStatus(status: ResourceCatalogStatus | null): void {
    this.#catalogStatus = status;
    this.#catalogUnavailableReason = status?.available ? "" : status?.unavailableReason ?? this.#catalogUnavailableReason;
    this.#render();
  }

  deactivate(): void {
    this.#active = false;
    this.#setDetailOpen(false);
  }

  #setDetailOpen(open: boolean): void {
    document.querySelector(".workspace-shell")?.classList.toggle("package-detail-open", open);
  }

  selectedRecord(): PublicResourcePackage | undefined {
    return this.#records.find((record) => record.id === this.#selectedId);
  }

  async downloadPackage(packageId: string): Promise<void> {
    const record = this.#records.find((candidate) => candidate.id === packageId);
    if (!record) throw new Error(`Unknown resource package: ${packageId}`);
    this.#selectedId = packageId;
    if (!this.#draftReleases.get(packageId)?.size) this.setDraftReleases(packageId, this.#catalogReleaseIds(record));
    await this.#downloadSelected([record]);
  }

  async applyPackage(packageId: string): Promise<void> {
    const record = this.#records.find((candidate) => candidate.id === packageId);
    if (!record) throw new Error(`Unknown resource package: ${packageId}`);
    if (!record.installedVersion) throw new Error("请先下载该公开资源");
    if (record.status === "update_available") throw new Error("请先下载该资源的更新版本");
    const draft = this.#draftReleases.get(packageId);
    const releaseIds = draft?.size ? [...draft]
      : record.activeReleaseIds.length ? [...record.activeReleaseIds] : this.#catalogReleaseIds(record);
    const loads: ResourcePackageLoad[] = [...this.#baselineReleases]
      .filter(([id]) => id !== packageId)
      .map(([id, ids]) => ({ packageId: id, releaseIds: [...ids] }));
    if (releaseIds.length) loads.push({ packageId, releaseIds });
    this.#selectedId = packageId;
    await this.#apply(loads);
  }

  setDraftReleases(packageId: string, releaseIds: Iterable<string>): void {
    const record = this.#records.find((candidate) => candidate.id === packageId);
    if (!record) throw new Error(`Unknown resource package: ${packageId}`);
    const allowed = new Set(this.#catalogReleaseIds(record));
    const next = new Set([...releaseIds].filter((releaseId) => allowed.has(releaseId)));
    if (next.size) this.#draftReleases.set(packageId, next);
    else this.#draftReleases.delete(packageId);
    this.#render();
    if (packageId === this.#selectedId) this.#showSelected();
  }

  async removeSelected(): Promise<void> {
    if (!this.#selectedId) return;
    await this.remove(this.#selectedId);
  }

  async remove(packageId: string): Promise<void> {
    const record = this.#records.find((candidate) => candidate.id === packageId);
    if (!record) throw new Error(`Unknown resource package: ${packageId}`);
    if (!record.installedVersion) return;
    const before = [...this.#records];
    this.#busy = true;
    this.#render();
    try {
      await workspaceApi.deleteResourcePackage(record.id);
      this.#records = await workspaceApi.resourcePackages();
      this.#draftReleases.delete(record.id);
      this.#baselineReleases.delete(record.id);
      this.#renderFilters();
      await this.#onApplied(before, this.#records);
    } finally {
      this.#busy = false;
      this.#render();
      this.#showSelected();
    }
  }

  #cloneReleaseMap(source: ReadonlyMap<string, ReadonlySet<string>>): Map<string, Set<string>> {
    return new Map([...source].map(([packageId, releaseIds]) => [packageId, new Set(releaseIds)]));
  }

  #releaseMapFromRecords(): Map<string, Set<string>> {
    return new Map(this.#records.filter((record) => record.activeReleaseIds.length).map((record) => [record.id, new Set(record.activeReleaseIds)]));
  }

  #catalogReleaseIds(record: PublicResourcePackage): string[] {
    // Once installed, only releases backed by a verified local footprint may
    // be selected. Before installation the catalog's declared releases are
    // the remote choices; their geometry is checked during installation.
    return [...new Set(record.installedVersion ? record.availableReleaseIds : record.releases)];
  }

  #renderFilters(): void {
    const container = byId("resource-package-filters");
    container.replaceChildren(...FILTERS.map(([field, label]) => {
      const group = document.createElement("fieldset");
      group.className = "resource-filter-group";
      group.dataset.filterKind = field;
      const legend = document.createElement("legend");
      legend.textContent = label;
      group.append(legend);
      const values = [...new Set(this.#records.flatMap((record) => record[field]))].sort();
      for (const value of values) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "resource-filter-chip";
        button.dataset.filterKind = field;
        const active = this.#filters.get(field)?.has(value) === true;
        button.dataset.active = String(active);
        button.setAttribute("aria-pressed", String(active));
        const box = document.createElement("span"); box.className = "cb"; box.textContent = "✓"; box.setAttribute("aria-hidden", "true");
        const swatch = document.createElement("span"); swatch.className = "bar"; swatch.setAttribute("aria-hidden", "true");
        const name = document.createElement("span"); name.className = "nm"; name.textContent = value;
        const count = document.createElement("span"); count.className = "mt"; count.textContent = String(this.#records.filter((record) => record[field].includes(value)).length);
        button.append(box, swatch, name, count);
        button.addEventListener("click", () => {
          const selected = this.#filters.get(field) ?? new Set<string>();
          if (selected.has(value)) selected.delete(value); else selected.add(value);
          if (selected.size) this.#filters.set(field, selected); else this.#filters.delete(field);
          this.#renderFilters();
          this.#render();
        });
        group.append(button);
      }
      return group;
    }));
  }

  #matchesState(record: PublicResourcePackage, state: ResourceStateFilter): boolean {
    if (state === "installed") return Boolean(record.installedVersion);
    if (state === "active") return record.active;
    if (state === "update_available") return record.status === "update_available";
    if (state === "failed") return this.#jobs.get(record.id)?.status === "failed";
    return true;
  }

  #renderStateFilters(visibleCount: number): void {
    const container = byId("resource-package-state-filters");
    for (const [state, label] of STATE_FILTERS) {
      const count = this.#records.filter((record) => this.#matchesState(record, state)).length;
      const button = container.querySelector<HTMLButtonElement>(`[data-resource-state="${state}"]`);
      if (!button) continue;
      button.setAttribute("aria-pressed", String(this.#stateFilter === state));
      button.setAttribute("aria-label", `筛选${label}资源：${count} 个`);
      button.querySelector("output")!.textContent = String(count);
      // A failed filter with no failed jobs is inert, but stays usable while selected so it can be switched away from.
      const inert = state === "failed" && count === 0 && this.#stateFilter !== "failed";
      button.disabled = inert;
      if (inert) button.title = "当前没有失败任务"; else button.removeAttribute("title");
    }
    byId("resource-package-visible-count").textContent = `显示 ${visibleCount} / ${this.#records.length}`;
  }

  #visibleRecords(): PublicResourcePackage[] {
    const filtered = this.#records.filter((record) => {
      if (!this.#matchesState(record, this.#stateFilter)) return false;
      const publicReleaseSearch = (record.publicReleases ?? []).flatMap((release) => [release.id, release.label, ...release.products.map((product) => product.name)]);
      const searchable = [record.name, record.description, record.surveyId, ...record.modalities, ...record.wavelengths, ...record.productTypes, ...record.facilities, ...record.releases, ...publicReleaseSearch].join(" ").toLocaleLowerCase();
      if (this.#search && !searchable.includes(this.#search)) return false;
      return FILTERS.every(([field]) => {
        const selected = this.#filters.get(field);
        return !selected?.size || record[field].some((value) => selected.has(value));
      });
    });
    const group = (record: PublicResourcePackage): number => {
      const loadable = this.#catalogReleaseIds(record).length > 0;
      if (record.active) return 0;
      if (record.installedVersion) return 1;
      if (loadable) return 2;
      return 3;
    };
    return filtered
      .map((record, index) => ({ record, index, group: group(record) }))
      .sort((left, right) => left.group - right.group || left.index - right.index)
      .map(({ record }) => record);
  }

  #render(): void {
    if (!this.#active) return;
    const visible = this.#visibleRecords();
    const selectedIsVisible = visible.some((record) => record.id === this.#selectedId);
    if (!selectedIsVisible) {
      this.#selectedId = visible[0]?.id ?? null;
      this.#showSelected();
    }
    const list = byId("resource-package-list");
    let notice = document.getElementById("resource-catalog-sync-status");
    if (!notice) {
      notice = document.createElement("p");
      notice.id = "resource-catalog-sync-status";
      notice.setAttribute("role", "status");
      list.before(notice);
    }
    notice.hidden = !this.#catalogStatus?.stale && !this.#catalogUnavailableReason;
    notice.className = "resource-package-notice";
    notice.textContent = this.#catalogStatus?.stale
      ? "最新同步失败；显示最后成功缓存，未回退版本"
      : this.#catalogUnavailableReason;
    notice.title = this.#catalogStatus?.stale
      ? `最新同步失败；显示最后成功缓存，未回退版本。${this.#catalogStatus.lastSyncError ?? ""}`
      : this.#catalogUnavailableReason ?? "";
    const groups: Array<{ key: string; label: string; records: PublicResourcePackage[] }> = [
      { key: "active", label: "已应用到天球", records: [] },
      { key: "installed", label: "已下载，尚未应用", records: [] },
      { key: "remote", label: "未下载，目录中可用", records: [] },
      { key: "unavailable", label: "暂无可加载几何", records: [] },
    ];
    visible.forEach((record) => {
      const index = record.active ? 0 : record.installedVersion ? 1 : this.#catalogReleaseIds(record).length ? 2 : 3;
      groups[index]!.records.push(record);
    });
    const rows = groups.flatMap((group) => {
      if (!group.records.length) return [];
      const section = document.createElement("section");
      section.className = "resource-package-group";
      section.dataset.resourceGroup = group.key;
      const heading = document.createElement("header");
      heading.className = "resource-package-group-heading";
      const title = document.createElement("strong");
      title.textContent = group.label;
      const count = document.createElement("output");
      count.textContent = String(group.records.length);
      heading.append(title, count);
      section.append(heading);
      section.append(...group.records.map((record) => {
      const row = document.createElement("article");
      row.className = "resource-package-row";
      row.dataset.id = record.id;
      row.dataset.status = record.status;
      row.dataset.selected = String(record.id === this.#selectedId);
      row.dataset.dirty = String(this.#packageIsDirty(record.id));
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      row.setAttribute("aria-label", `查看 ${record.name} 的公开版本`);
      // Installed packages carry their globe colour; remote ones stay neutral like the design's grey bars.
      row.style.setProperty("--c", record.installedVersion ? surveyDisplayColor(record.surveyId, record.surveyColor) : "#8d90b8");
      const bar = document.createElement("span");
      bar.className = "resource-package-bar";
      bar.setAttribute("aria-hidden", "true");
      const selectRow = () => {
        this.#selectedId = record.id;
        for (const element of list.querySelectorAll<HTMLElement>(".resource-package-row")) {
          element.dataset.selected = String(element.dataset.id === record.id);
        }
        this.#showSelected();
        this.#setDetailOpen(true);
      };
      row.addEventListener("contextmenu", (event) => {
        selectRow();
        showContextMenu(event, this.#contextMenuActions(record));
      });
      row.addEventListener("click", (event) => {
        if ((event.target as HTMLElement).closest("input")) return;
        selectRow();
      });
      row.addEventListener("keydown", (event) => {
        if (event.target instanceof HTMLElement && event.target.closest("input")) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        selectRow();
      });

      const draft = this.#draftReleases.get(record.id) ?? new Set<string>();
      const available = this.#catalogReleaseIds(record);
      row.dataset.loadable = String(available.length > 0);
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.checked = available.length > 0 && draft.size === available.length;
      toggle.indeterminate = draft.size > 0 && draft.size < available.length;
      toggle.disabled = this.#busy || available.length === 0;
      toggle.setAttribute("aria-label", `选择${record.name}的全部发布版本`);
      if (available.length === 0) {
        toggle.title = "尚无经过校验的真实覆盖，不能应用到天球";
      }
      toggle.className = "resource-package-check";
      toggle.addEventListener("click", (event) => event.stopPropagation());
      toggle.addEventListener("change", () => {
        this.#selectedId = record.id;
        if (toggle.checked) this.#draftReleases.set(record.id, new Set(available));
        else this.#draftReleases.delete(record.id);
        this.#render();
        this.#showSelected();
      });

      const identity = document.createElement("div");
      const heading = document.createElement("strong"); heading.textContent = record.name;
      const description = document.createElement("p"); description.textContent = record.description;
      identity.title = record.description;
      identity.append(heading, description);

      const version = document.createElement("span");
      version.className = "resource-package-version";
      const publicReleaseCount = record.publicReleases?.length ?? record.releases.length;
      const releaseSummary = publicReleaseCount === available.length
        ? `${publicReleaseCount} 个公开版本`
        : `${publicReleaseCount} 个公开版本 · ${available.length} 个可应用`;
      const firstRelease = record.publicReleases?.[0];
      const productNames = record.productTypes.length
        ? record.productTypes
        : [...new Set((record.publicReleases ?? []).flatMap((release) => release.products.map((product) => product.name)))];
      // One release reads "release · product"; several collapse to a count so the row stays one line.
      version.textContent = publicReleaseCount === 1 && firstRelease
        ? [firstRelease.label, ...productNames].join(" · ")
        : [releaseSummary, ...productNames.slice(0, 1)].join(" · ");
      version.title = `${releaseSummary}${productNames.length ? ` · ${productNames.join("、")}` : ""} · ${bytes(record.sizeBytes)}`;

      const bands = document.createElement("span");
      bands.className = "resource-package-bands";
      bands.textContent = record.wavelengths.join(" · ") || "--";
      bands.title = record.wavelengths.join("、");

      const withDot = (node: HTMLElement, text: string): void => {
        const dot = document.createElement("i");
        dot.setAttribute("aria-hidden", "true");
        node.replaceChildren(dot, document.createTextNode(text));
      };
      const coverage = document.createElement("span");
      coverage.className = "resource-package-tag resource-package-coverage";
      const coverageState = available.length > 0 ? "loadable" : record.coverageAuthorities.length ? "pending" : "missing";
      coverage.dataset.coverage = coverageState;
      withDot(coverage, coverageState === "loadable" ? `真实覆盖 · ${String(available.length).padStart(2, "0")}` : coverageState === "pending" ? "待补充几何" : "未收录");
      if (record.coverageAuthorities.length) coverage.title = `覆盖来源：${record.coverageAuthorities.join("、")}`;

      const status = document.createElement("span");
      status.className = "resource-package-status";
      const job = this.#jobs.get(record.id);
      withDot(status, job && job.status !== "completed" ? this.#jobLabel(job) : STATUS_LABELS[record.status]);
      if (job?.status === "failed") status.dataset.job = "failed";
      else if (job && job.status !== "completed") status.dataset.job = "running";

      const progress = document.createElement("div");
      progress.className = "item-progress resource-package-progress";
      progress.hidden = !job || job.status === "completed";
      if (job) {
        const percent = job.totalBytes ? Math.min(100, (job.downloadedBytes / job.totalBytes) * 100) : 0;
        const determinate = job.phase === "downloading" && job.totalBytes > 0;
        progress.style.setProperty("--item-progress", `${percent}%`);
        progress.dataset.mode = job.status === "failed" ? "failed" : determinate ? "determinate" : "indeterminate";
        progress.dataset.status = job.status;
        progress.setAttribute("role", "progressbar");
        progress.setAttribute("aria-label", `${record.name}${this.#jobLabel(job)}`);
        progress.setAttribute("aria-valuemin", "0");
        progress.setAttribute("aria-valuemax", "100");
        if (determinate) progress.setAttribute("aria-valuenow", String(Math.round(percent)));
      }
      const actions = document.createElement("span");
      actions.className = "resource-package-actions";
      const open = document.createElement("span");
      open.className = "resource-package-open";
      open.textContent = "详情 ›";
      actions.append(toggle, open);
      row.append(bar, identity, version, bands, coverage, status, actions, progress);
      return row;
      }));
      return [section];
    });
    list.replaceChildren(...rows);

    const selectedPackages = this.#draftReleases.size;
    const dirtyPackages = this.#records.filter((record) => this.#packageIsDirty(record.id)).length;
    const activeFilterCount = [...this.#filters.values()].reduce((total, values) => total + values.size, 0)
      + Number(this.#stateFilter !== "all") + Number(Boolean(this.#search));
    this.#renderStateFilters(visible.length);
    byId("resource-package-count").textContent = String(this.#records.length);
    byId("resource-package-installed-count").textContent = String(this.#records.filter((record) => record.installedVersion).length);
    byId("resource-package-active-count").textContent = String(this.#records.filter((record) => record.active).length);
    byId("resource-package-selected-count").textContent = String(selectedPackages);
    byId("resource-package-filter-summary").textContent = activeFilterCount ? `${activeFilterCount} 个筛选条件` : "全部公开资源";
    byId<HTMLButtonElement>("resource-package-filter-clear").disabled = activeFilterCount === 0;
    const apply = byId<HTMLButtonElement>("resource-package-apply");
    const pendingUpdates = this.#records.some((record) => record.status === "update_available");
    apply.disabled = this.#busy || (dirtyPackages === 0 && !pendingUpdates);
    apply.querySelector("span")!.textContent = this.#busy ? "处理中…" : pendingUpdates ? "更新并应用到天球" : "应用到天球";
    const empty = byId("resource-package-empty");
    empty.hidden = visible.length > 0;
    empty.textContent = this.#catalogUnavailableReason
      ? "公开资源目录暂不可用，请同步目录后重试。"
      : !this.#records.length ? "公开资源目录为空，请先同步目录。"
      : this.#stateFilter === "failed" && !this.#records.some((record) => this.#matchesState(record, "failed"))
        ? "当前会话暂无服务器已确认失败的下载任务。"
        : "没有符合当前状态、搜索与维度筛选条件的公开覆盖资源；可清除筛选查看全部。";
  }

  #packageIsDirty(packageId: string): boolean {
    return !equalSets(this.#draftReleases.get(packageId) ?? new Set(), this.#baselineReleases.get(packageId) ?? new Set());
  }

  #showSelected(): void {
    const record = this.selectedRecord();
    if (!record) return;
    this.#onSelected(record, new Set(this.#draftReleases.get(record.id) ?? []), {
      setDraftReleases: (releaseIds) => this.setDraftReleases(record.id, releaseIds),
      remove: () => this.remove(record.id),
    });
  }

  #contextMenuActions(record: PublicResourcePackage): ContextMenuAction[] {
    const releaseIds = this.#catalogReleaseIds(record);
    const job = this.#jobs.get(record.id);
    const busy = this.#busy || job?.status === "queued" || job?.status === "running";
    return [
      { label: "下载资源", disabled: busy || !releaseIds.length || Boolean(record.installedVersion && record.status !== "update_available"),
        title: !releaseIds.length ? "当前目录没有可下载版本" : record.installedVersion && record.status !== "update_available" ? "资源已下载" : "仅下载当前资源包，不应用到天球",
        run: () => { void this.downloadPackage(record.id).catch(this.#onError); } },
      { label: "应用到天球", disabled: busy || !record.installedVersion || record.status === "update_available" || !releaseIds.length,
        title: record.status === "update_available" ? "请先下载更新版本" : !record.installedVersion ? "请先下载该资源" : !releaseIds.length ? "当前没有可应用版本" : "保留其他已应用资源，只应用当前资源包",
        run: () => { void this.applyPackage(record.id).catch(this.#onError); } },
      { label: "卸载资源", disabled: busy || !record.installedVersion,
        title: record.installedVersion ? "移除天球覆盖并卸载服务器上的资源文件" : "资源尚未下载",
        run: () => { void this.remove(record.id).catch(this.#onError); } },
    ];
  }

  #jobLabel(job: ResourcePackageJob): string {
    if (job.status === "failed") return "下载失败";
    if (job.phase === "queued") return "等待下载";
    if (job.phase === "downloading") return job.totalBytes ? `下载 ${Math.round(job.downloadedBytes / job.totalBytes * 100)}%` : "下载中";
    if (job.phase === "verifying") return "校验中";
    if (job.phase === "installing") return "安装中";
    return "已下载";
  }

  #downloadQueue(): PublicResourcePackage[] {
    return this.#records.filter((record) => record.status === "update_available"
      || (this.#draftReleases.has(record.id) && !record.installedVersion));
  }

  async #downloadSelected(queueOverride?: PublicResourcePackage[]): Promise<void> {
    const queue = queueOverride ?? this.#downloadQueue();
    if (this.#busy) return;
    if (!queue.length) return;
    this.#busy = true;
    this.#render();
    const errors: Error[] = [];
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < queue.length) {
        const record = queue[cursor++];
        if (!record) return;
        try {
          const job = await workspaceApi.installResourcePackage(record.id);
          this.#jobs.set(record.id, job);
          notifyWorkspace("资源包下载已开始", record.name, { tone: "info" });
          await this.#waitForJob(record.id, job);
        } catch (error) {
          errors.push(error instanceof Error ? error : new Error(String(error)));
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, () => worker()));
      this.#records = await workspaceApi.resourcePackages();
      this.#renderFilters();
    } finally {
      this.#busy = false;
      this.#render();
      this.#showSelected();
    }
    if (errors.length) {
      const message = `${errors.length} 个巡天资源下载或安装失败：${errors[0]?.message ?? "未知错误"}`;
      notifyWorkspace("资源包下载或安装失败", message, { tone: "error" });
      throw new ResourcePackageNotificationError(message);
    }
    notifyWorkspace("资源包下载、校验和安装完成", `已处理 ${queue.length} 个资源包`, { tone: "success" });
  }

  async #waitForJob(packageId: string, initial: ResourcePackageJob): Promise<void> {
    let job = initial;
    while (job.status === "queued" || job.status === "running") {
      const previous = this.#jobs.get(packageId);
      if (previous?.phase !== job.phase) {
        const record = this.#records.find((candidate) => candidate.id === packageId);
        const phaseSummary: Record<NonNullable<ResourcePackageJob["phase"]>, string> = {
          queued: "资源包等待下载",
          downloading: "资源包正在下载",
          verifying: "资源包正在校验",
          installing: "资源包正在安装",
          completed: "资源包已安装",
          failed: "资源包安装失败",
        };
        if (record && job.phase) notifyWorkspace(phaseSummary[job.phase], record.name, { tone: "info" });
      }
      this.#jobs.set(packageId, job);
      this.#render();
      await new Promise((resolve) => setTimeout(resolve, 250));
      job = await workspaceApi.resourcePackageJob(job.id);
    }
    this.#jobs.set(packageId, job);
    this.#render();
    const record = this.#records.find((candidate) => candidate.id === packageId);
    if (job.status === "failed") {
      throw new Error(job.error ?? "资源包安装失败");
    }
  }

  async #apply(loads?: ResourcePackageLoad[]): Promise<void> {
    if (!loads && this.#downloadQueue().length) throw new Error("仍有公开覆盖资源尚未下载");
    const selectedLoads = loads ?? [...this.#draftReleases].filter(([, releaseIds]) => releaseIds.size).map(([packageId, releaseIds]) => ({
      packageId, releaseIds: [...releaseIds],
    }));
    this.#busy = true;
    this.#render();
    const before = this.#records;
    try {
      this.#records = await workspaceApi.setActiveResourcePackages(selectedLoads);
      this.#baselineReleases = this.#releaseMapFromRecords();
      this.#draftReleases = this.#cloneReleaseMap(this.#baselineReleases);
      await this.#onApplied(before, this.#records);
      this.#renderFilters();
      notifyWorkspace("资源包已应用", "公共覆盖图层已更新", { tone: "success" });
    } finally {
      this.#busy = false;
      this.#render();
      this.#showSelected();
    }
  }

  async #applySelection(): Promise<void> {
    if (this.#busy) return;
    await this.#downloadSelected();
    await this.#apply();
  }
}
