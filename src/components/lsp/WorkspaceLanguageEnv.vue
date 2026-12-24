<script setup lang="ts">
/**
 * 文件树顶部的「语言环境」入口（工作区级）：一个很小的图标按钮 + 点开面板。
 *
 * 日常只留：每语言状态（就绪 / 索引中 / 未安装 / 启动失败 / 已休眠 / 内存）、总开关
 * （默认关，开着才起进程、grep 顺带作答也随之生效）、缺包时的一键安装。
 * 配一次就不看的「手动指定 server 路径 / 参数」「排除目录」「手动安装说明」收进「高级…」；
 * 启动失败的行自动展开高级以便改路径。
 *
 * Java 工作区 JDK 不在这里——它是给运行配置启动进程用的，在 设置 › Java / 运行。
 */
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import { useWorkspaceLsp } from "@/composables/useWorkspaceLsp";
import { formatMemory, useLspStatus, type LspServerStatus } from "@/composables/useLspStatus";
import { useLanguagePacks } from "@/composables/useLanguagePacks";
import { useMarketplace } from "@/composables/useMarketplace";
import { useTabOpeners } from "@/composables/useTabOpeners";
import { useLanguageEnvReveal } from "@/composables/useLanguageEnvReveal";
import { installGuideFor } from "@/lspInstallGuide";
import { api } from "@/api";
import AInput from "@/ui/AInput.vue";
import FilePickerDialog from "../FilePickerDialog.vue";
import ExcludeDirsDialog from "../ExcludeDirsDialog.vue";

const props = defineProps<{ workspaceRoot?: string }>();

const root = computed(() => props.workspaceRoot ?? "");
const lsp = useWorkspaceLsp(() => root.value);
const status = useLspStatus(() => root.value, lsp.enabled);
// 语言包（插件市场同一份状态）：未安装 / 启动失败的行直接给「一键安装」，装好后重探
const packs = useLanguagePacks();
watch(packs.revision, () => {
  if (lsp.enabled.value) void status.probe();
});

// 文件选择 / 排除目录弹窗可见性（Teleport 到 body；面板的点击外关闭要避开它们）
const excludeDialogVisible = ref(false);
const filePickerVisible = ref(false);
const filePickerLang = ref<string>("");

// ── 面板开关（点击外关闭 / Esc）──
const open = ref(false);
const rootEl = ref<HTMLElement | null>(null);
const popEl = ref<HTMLElement | null>(null);
const anchorEl = ref<HTMLElement | null>(null);
const popPos = ref({ left: 0, top: 0 });

function place() {
  const r = anchorEl.value?.getBoundingClientRect();
  if (!r) return;
  popPos.value = {
    left: Math.max(8, Math.min(r.right - 388, window.innerWidth - 396)),
    top: Math.min(r.bottom + 6, window.innerHeight - 280),
  };
}

function openPanel() {
  if (open.value) return;
  open.value = true;
  place();
  void status.probe();
  void packs.refresh();
  void loadOverrides();
}

function toggle() {
  if (open.value) {
    open.value = false;
    return;
  }
  openPanel();
}

function onDocDown(e: MouseEvent) {
  // 文件选择 / 排除目录弹窗期间不关闭（它们 Teleport 在 body，不在 popEl 里）
  if (filePickerVisible.value || excludeDialogVisible.value) return;
  const t = e.target as Node;
  if (rootEl.value?.contains(t) || popEl.value?.contains(t)) return;
  open.value = false;
}
function onKey(e: KeyboardEvent) {
  // 只在面板真开着时才消费（preventDefault 标记：PermissionDialog 的 window 级
  // Esc 见 defaultPrevented 让路）；没开着就不是本组件的按键，不拦截。
  if (e.key === "Escape" && open.value) {
    e.preventDefault();
    open.value = false;
  }
}
onMounted(() => {
  document.addEventListener("mousedown", onDocDown);
  document.addEventListener("keydown", onKey);
  consumeReveal();
});
onUnmounted(() => {
  document.removeEventListener("mousedown", onDocDown);
  document.removeEventListener("keydown", onKey);
});

// ── 从文件头浮层「工作区语言环境 →」路由过来：自动展开 ──
const reveal = useLanguageEnvReveal();
function consumeReveal() {
  if (!root.value) return;
  if (reveal.takeOpen(root.value)) openPanel();
}
watch(() => reveal.pending.value, consumeReveal);

const STATUS_TEXT: Record<LspServerStatus, string> = {
  ok: "就绪", missing: "未安装", failed: "启动失败", idle: "待探测", indexing: "索引中…", sleeping: "已休眠",
};

// ── 语言行 ──
const langRows = computed(() => status.langs.value.map((x) => {
  const pack = packs.packForLang(x.lang);
  return {
    ...x,
    name: x.lang === "typescript" ? "TypeScript / JavaScript" : installGuideFor(x.lang)?.displayName ?? x.lang,
    server: installGuideFor(x.lang)?.serverBinary ?? "—",
    pack,
    /** 未装 / 起不来，且有对应语言包没装上：给一键安装 */
    offerPack: !!pack && !pack.installed && (x.status === "missing" || x.status === "failed"),
  };
}));

// 启动失败 → 自动展开「高级」，让改路径够得着
const advancedOpen = ref(false);
watch(langRows, (rows) => {
  if (rows.some((r) => r.status === "failed")) advancedOpen.value = true;
});

// ── 排除目录（浏览工作空间多选弹窗；chips 单个 ✕ 删 + 保存）──
const localExcludes = ref<string[]>([...lsp.excludes.value]);
watch(
  () => lsp.excludes.value,
  (v) => {
    if (!lsp.excludesDirty.value) localExcludes.value = [...v];
  },
);
watch(root, () => {
  localExcludes.value = [...lsp.excludes.value];
  advancedOpen.value = false;
  loadOverrides();
});

function removeExclude(i: number) {
  localExcludes.value = localExcludes.value.filter((_, idx) => idx !== i);
  lsp.excludesDirty.value = true;
}
async function saveExcludes() {
  await lsp.saveExcludes(localExcludes.value);
}
function onExcludesPicked(paths: string[]) {
  const merged = [...localExcludes.value];
  for (const p of paths) if (!merged.includes(p)) merged.push(p);
  localExcludes.value = merged;
  lsp.excludesDirty.value = true;
}

async function setEnabled(v: boolean) {
  await lsp.setEnabled(v);
  if (v) void status.probe();
}

// ── 安装入口 ──
const marketplace = useMarketplace();
const openers = useTabOpeners();
function openLanguagePacks() {
  open.value = false;
  marketplace.requestedCategory.value = "langpacks";
  openers.openView("marketplace");
}
async function openGuide() {
  try {
    await api.openLspInstallGuide();
  } catch (e) {
    console.warn("[WorkspaceLanguageEnv] 打开安装向导失败:", e);
  }
}

// ── 文件浏览弹窗（server 二进制选择）──
function openFilePicker(lang: string) {
  filePickerLang.value = lang;
  filePickerVisible.value = true;
}
function onFilePicked(path: string) {
  const lang = filePickerLang.value;
  if (lang) draftFor(lang).program = path;
  filePickerLang.value = "";
}

// ── 高级：服务器覆盖（lsp.servers[lang]：program + args，优先级高于 PATH 发现）──
interface OverrideDraft { program: string; args: string }
const overrides = ref<Record<string, OverrideDraft>>({});
const savedOverrides = ref<Record<string, { program: string; args: string[] }>>({});

async function loadOverrides() {
  try {
    const s = await api.getSettings();
    savedOverrides.value = { ...(s.lsp?.servers ?? {}) };
    if (!savedOverrides.value.typescript && savedOverrides.value.javascript) {
      savedOverrides.value.typescript = savedOverrides.value.javascript;
    }
    overrides.value = {};
    for (const [lang, o] of Object.entries(savedOverrides.value)) {
      overrides.value[lang] = { program: o.program, args: o.args.join(" ") };
    }
  } catch { /* 读失败静默（后端异常不阻断面板） */ }
}

function draftFor(lang: string): OverrideDraft {
  if (!overrides.value[lang]) overrides.value[lang] = { program: "", args: "" };
  return overrides.value[lang];
}
function isOverrideDirty(lang: string): boolean {
  const d = draftFor(lang);
  const o = savedOverrides.value[lang];
  return !o || o.program !== d.program || o.args.join(" ") !== d.args;
}
function hasOverride(lang: string): boolean {
  return !!savedOverrides.value[lang]?.program;
}
async function saveOverride(lang: string) {
  const d = draftFor(lang);
  const servers = { ...savedOverrides.value };
  // 共享服务的旧 JavaScript 覆盖随本次显式保存迁移，清除时也不让旧配置复活。
  if (lang === "typescript") delete servers.javascript;
  if (d.program.trim()) {
    servers[lang] = {
      program: d.program.trim(),
      args: d.args.trim() ? d.args.trim().split(/\s+/) : [],
    };
  } else {
    delete servers[lang];
  }
  try {
    // setSettings 按顶层键整个替换：先读回 lsp 的其余字段（如 idleSleepMinutes）一并写，别冲掉
    const current = (await api.getSettings()).lsp ?? {};
    await api.setSettings({ lsp: { ...current, servers } });
    savedOverrides.value = servers;
    // 覆盖改了 server 启动方式 → 重拉该工作区 server（disable→enable）
    if (lsp.enabled.value) {
      await lsp.setEnabled(false);
      await lsp.setEnabled(true);
      void status.probe();
    }
  } catch (e) {
    // 保存失败：保留编辑态让用户能重试/修改，并落日志
    console.warn(`[WorkspaceLanguageEnv] 保存 ${lang} 服务器覆盖失败，编辑态已保留:`, e);
  }
}
async function clearOverride(lang: string) {
  overrides.value[lang] = { program: "", args: "" };
  await saveOverride(lang);
}


defineExpose({ openPanel });
</script>

<template>
  <div ref="rootEl" class="lpe-wrap">
    <button
      ref="anchorEl"
      class="lpe-trigger"
      :class="{ on: open }"
      v-tooltip="'语言环境（本工作区）'"
      aria-label="语言环境（本工作区）"
      :aria-expanded="open"
      @click.stop="toggle"
    >
      <!-- 滑块图标：和「通用设置」同形，表调参（工作区级语言环境） -->
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path d="M4 7h10M4 12h16M4 17h7" />
        <circle cx="18" cy="7" r="2" />
        <circle cx="14" cy="17" r="2" />
      </svg>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="popEl"
        class="lpe-panel"
        role="dialog"
        aria-label="语言环境"
        :style="{ left: `${popPos.left}px`, top: `${popPos.top}px` }"
      >
        <div class="lpe-header">
          <div class="lpe-head-main">
            <span class="lpe-title">语言环境</span>
            <span class="lpe-scope" v-tooltip="root">{{ root }}</span>
          </div>
          <label class="lpe-toggle" :class="{ on: lsp.enabled.value }" v-tooltip="'本工作区总开关（默认关）'">
            <input
              type="checkbox"
              :checked="lsp.enabled.value"
              @change="setEnabled(($event.target as HTMLInputElement).checked)"
            />
            <span class="lpe-toggle-track"></span>
          </label>
        </div>

        <div class="lpe-body">
          <div v-if="langRows.length === 0" class="lpe-empty">
            {{
              !lsp.enabled.value
                ? "LSP 已关闭 — 打开开关开始探测"
                : status.probing
                  ? "正在探测项目语言…"
                  : root
                    ? "未检测到项目语言"
                    : "新建项目后可用"
            }}
          </div>

          <div v-for="row in langRows" :key="row.lang" class="lang-block">
            <div class="lang-row">
              <svg v-if="row.status === 'indexing'" class="st-dot-spin" width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M6 1.5a4.5 4.5 0 1 0 4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
              </svg>
              <span v-else class="st-dot" :class="`st-dot--${row.status}`" />
              <span class="lang-name">{{ row.name }}</span>
              <span class="lang-server">{{ row.server }}</span>
              <span class="lang-status" :class="`lang-status--${row.status}`">{{ STATUS_TEXT[row.status] }}</span>
              <span
                v-if="row.memory"
                class="lang-mem"
                v-tooltip="'语言服务器实际占用的内存（约 30 秒刷新一次）'"
              >{{ formatMemory(row.memory) }}</span>
            </div>

            <div v-if="row.note" class="lang-note-row">{{ row.note }}</div>
            <div v-if="row.status === 'failed' && row.error" class="err-hint">{{ row.error }}</div>

            <!-- 未装 / 起不来且有语言包没装：一键安装 -->
            <div v-if="row.offerPack && row.pack" class="pack-cta">
              <button
                class="pack-btn"
                :disabled="!!packs.busy.value[row.pack.id] || row.pack.installing"
                @click="packs.install(row.pack.id)"
              >
                {{ packs.busy.value[row.pack.id] || row.pack.installing ? `安装中…${packs.progressText(row.pack.id)}` : `一键安装 ${row.pack.name} 语言包` }}
              </button>
              <div v-if="packs.errors.value[row.pack.id]" class="err-hint">{{ packs.errors.value[row.pack.id] }}</div>
            </div>
          </div>

          <div class="market-row">
            <span class="market-hint">缺其它语言？</span>
            <button class="link-btn" @click="openLanguagePacks">在 Aide 市场安装语言服务器 →</button>
          </div>

          <!-- 高级：平时收起；启动失败自动展开 -->
          <div class="adv-divider"></div>
          <button class="adv-toggle" :aria-expanded="advancedOpen" @click="advancedOpen = !advancedOpen">
            <svg class="adv-caret" width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 1l3 3-3 3"/></svg>
            高级：手动指定路径、排除目录
          </button>

          <div v-if="advancedOpen" class="adv-body">
            <template v-if="langRows.length > 0">
              <div v-for="row in langRows" :key="`adv-${row.lang}`" class="adv-lang">
                <div class="section-label">{{ row.name }} 的 server</div>
                <div class="path-row">
                  <AInput
                    unstyled
                    v-model="draftFor(row.lang).program"
                    class="path-input"
                    placeholder="server 完整路径（留空 = 自动查找）"
                    @keydown.enter="saveOverride(row.lang)"
                  />
                  <button class="browse-btn" @click="openFilePicker(row.lang)">浏览…</button>
                </div>
                <div class="path-row">
                  <AInput
                    unstyled
                    v-model="draftFor(row.lang).args"
                    class="args-input"
                    placeholder="参数（空格分隔，可选）"
                    @keydown.enter="saveOverride(row.lang)"
                  />
                  <button v-if="hasOverride(row.lang)" class="clear-btn" @click="clearOverride(row.lang)">清除</button>
                  <button v-if="isOverrideDirty(row.lang)" class="save-btn" @click="saveOverride(row.lang)">保存</button>
                </div>
              </div>
            </template>

            <div class="adv-section">
              <div class="section-label">排除目录（不发给 LSP）</div>
              <div v-if="localExcludes.length > 0" class="exclude-list">
                <span v-for="(dir, i) in localExcludes" :key="i" class="chip">
                  {{ dir }}
                  <button class="chip-x" v-tooltip="'移除'" @click="removeExclude(i)">✕</button>
                </span>
              </div>
              <div class="adv-actions">
                <button class="browse-btn" @click="excludeDialogVisible = true">浏览工作空间目录…</button>
                <button v-if="lsp.excludesDirty.value" class="save-btn" @click="saveExcludes">保存排除配置</button>
              </div>
            </div>

            <button class="link-btn adv-guide" @click="openGuide">手动安装说明 ↗</button>
          </div>
        </div>

        <div class="lpe-foot">
          <span class="lpe-hint">开关默认关；开着才起进程、grep 顺带作答也随之生效</span>
        </div>
      </div>
    </Teleport>

    <!-- 文件浏览 + 排除目录弹窗（Teleport to body） -->
    <FilePickerDialog v-model:visible="filePickerVisible" @confirm="onFilePicked" />
    <ExcludeDirsDialog v-model:visible="excludeDialogVisible" :workspace-root="root" @confirm="onExcludesPicked" />
  </div>
</template>

<style scoped>
.lpe-wrap { position: relative; display: inline-flex; align-items: center; }

.lpe-trigger {
  width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center;
  border-radius: var(--aide-radius-sm); color: var(--aide-text-muted);
  background: transparent; border: none; cursor: pointer; flex-shrink: 0;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}
.lpe-trigger:hover { background: var(--aide-surface-hover); color: var(--aide-text-primary); }
.lpe-trigger.on { background: var(--aide-accent-subtle, color-mix(in srgb, var(--aide-accent) 13%, transparent)); color: var(--aide-accent); }

/* 面板（Teleport 到 body，fixed 定位） */
.lpe-panel {
  position: fixed; z-index: 60; width: 392px;
  background: var(--aide-bg-raised);
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-lg);
  box-shadow: var(--aide-shadow-lg);
  overflow: hidden;
  font-family: inherit;
}
.lpe-header {
  display: flex; align-items: center; gap: 8px;
  padding: 11px 14px; border-bottom: 1px solid var(--aide-border-subtle);
}
.lpe-head-main { min-width: 0; flex: 1; display: flex; flex-direction: column; }
.lpe-title { font-size: 13px; font-weight: 600; color: var(--aide-text-primary); }
.lpe-scope {
  font-size: 10.5px; color: var(--aide-text-muted);
  font-family: var(--aide-font-mono, "Cascadia Code", Consolas, monospace);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.lpe-toggle { display: inline-flex; align-items: center; cursor: pointer; flex-shrink: 0; }
.lpe-toggle input { position: absolute; opacity: 0; pointer-events: none; }
.lpe-toggle-track {
  width: 30px; height: 17px; border-radius: 999px; background: var(--aide-surface-active);
  position: relative; transition: background var(--aide-ease-t);
}
.lpe-toggle-track::after {
  content: ""; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px;
  border-radius: 50%; background: var(--aide-text-secondary);
  transition: transform var(--aide-ease-t), background var(--aide-ease-t);
}
.lpe-toggle.on .lpe-toggle-track { background: var(--aide-accent); }
.lpe-toggle.on .lpe-toggle-track::after { transform: translateX(13px); background: var(--aide-bg-deep); }

.lpe-body {
  padding: 10px 14px 12px; display: flex; flex-direction: column; gap: 10px;
  max-height: 420px; overflow: auto;
}
.lpe-empty { font-size: 12px; color: var(--aide-text-muted); padding: 6px 2px; }

.lang-block {
  border: 1px solid var(--aide-border-subtle); border-radius: var(--aide-radius-md);
  padding: 9px 10px; display: flex; flex-direction: column; gap: 7px;
}
.lang-row { display: flex; align-items: center; gap: 7px; font-size: 12px; min-width: 0; }
.st-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; background: var(--aide-text-muted); }
.st-dot--ok { background: var(--aide-success); }
.st-dot--missing { background: var(--aide-danger); }
.st-dot--failed { background: var(--aide-danger); }
.st-dot--idle, .st-dot--sleeping { background: transparent; border: 1.5px solid var(--aide-text-muted); width: 7px; height: 7px; }
.st-dot-spin { color: var(--aide-warning); flex-shrink: 0; animation: lpe-spin 1s linear infinite; }
@keyframes lpe-spin { to { transform: rotate(360deg); } }
.lang-name { font-weight: 600; color: var(--aide-text-primary); white-space: nowrap; }
.lang-server {
  color: var(--aide-text-muted); font-size: 10.5px; white-space: nowrap;
  font-family: var(--aide-font-mono, "Cascadia Code", Consolas, monospace);
  overflow: hidden; text-overflow: ellipsis; min-width: 0;
}
.lang-status { margin-left: auto; font-size: 11px; white-space: nowrap; }
.lang-status--ok { color: var(--aide-success); }
.lang-status--indexing { color: var(--aide-warning); }
.lang-status--missing, .lang-status--failed { color: var(--aide-danger); }
.lang-status--idle, .lang-status--sleeping { color: var(--aide-text-muted); }
.lang-mem { font-size: 10.5px; color: var(--aide-text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; flex-shrink: 0; }
.lang-note-row { font-size: 11px; color: var(--aide-text-muted); line-height: 1.5; }
.err-hint {
  font-size: 11px; line-height: 1.5; color: var(--aide-danger); word-break: break-word;
  background: color-mix(in srgb, var(--aide-danger) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--aide-danger) 22%, transparent);
  border-radius: var(--aide-radius-sm); padding: 5px 7px;
}
.pack-cta { display: flex; flex-direction: column; gap: 5px; }
.pack-btn {
  align-self: flex-start; font-size: 11.5px; padding: 4px 10px; border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border); background: var(--aide-surface-default);
  color: var(--aide-text-primary); cursor: pointer;
}
.pack-btn:hover { background: var(--aide-surface-hover); }
.pack-btn:disabled { opacity: .6; cursor: default; }

.market-row { display: flex; align-items: center; gap: 6px; font-size: 11.5px; }
.market-hint { color: var(--aide-text-muted); }
.link-btn { font-size: 11.5px; color: var(--aide-accent); background: none; border: none; padding: 0; cursor: pointer; }
.link-btn:hover { color: var(--aide-accent-hover); text-decoration: underline; }

.adv-divider { height: 1px; background: var(--aide-border-subtle); }
.adv-toggle {
  display: inline-flex; align-items: center; gap: 6px; align-self: flex-start;
  font-size: 11.5px; color: var(--aide-text-secondary); background: none; border: none; padding: 1px 0; cursor: pointer;
}
.adv-toggle:hover { color: var(--aide-text-primary); }
.adv-caret { transition: transform var(--aide-ease-t); flex-shrink: 0; }
.adv-toggle[aria-expanded="true"] .adv-caret { transform: rotate(90deg); }
.adv-body { display: flex; flex-direction: column; gap: 10px; }
.adv-lang { display: flex; flex-direction: column; gap: 5px; }
.section-label { font-size: 11px; color: var(--aide-text-muted); }
.path-row { display: flex; align-items: center; gap: 6px; }
.path-input, .args-input {
  flex: 1; min-width: 0; height: 25px; border-radius: var(--aide-radius-sm);
  background: var(--aide-surface-default); border: 1px solid var(--aide-border);
  padding: 0 8px; font-size: 11px; color: var(--aide-text-primary);
  font-family: var(--aide-font-mono, "Cascadia Code", Consolas, monospace);
}
.browse-btn, .clear-btn, .save-btn {
  font-size: 11px; padding: 3px 8px; border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border); background: var(--aide-surface-default);
  color: var(--aide-text-secondary); cursor: pointer; white-space: nowrap;
}
.browse-btn:hover, .clear-btn:hover { background: var(--aide-surface-hover); color: var(--aide-text-primary); }
.save-btn { color: var(--aide-accent); border-color: color-mix(in srgb, var(--aide-accent) 35%, transparent); }
.save-btn:hover { background: var(--aide-accent-subtle, color-mix(in srgb, var(--aide-accent) 13%, transparent)); }
.exclude-list { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px;
  font-family: var(--aide-font-mono, "Cascadia Code", Consolas, monospace);
  background: var(--aide-surface-default); border: 1px solid var(--aide-border-subtle);
  border-radius: 5px; padding: 2px 6px; color: var(--aide-text-secondary);
  max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.chip-x { background: none; border: none; color: var(--aide-text-muted); cursor: pointer; padding: 0; }
.chip-x:hover { color: var(--aide-danger); }
.adv-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.adv-guide { align-self: flex-start; }
.lpe-foot {
  border-top: 1px solid var(--aide-border-subtle);
  padding: 8px 14px;
}
.lpe-hint { font-size: 11px; color: var(--aide-text-muted); }
</style>
