<script setup lang="ts">
/**
 * 打开文件头部的语言状态点：原来的语言标签（TS / Rust…）变成可点的小胶囊，
 * 状态取自 Host 状态板（就绪 / 索引中 / 未安装 / 启动失败 / 已休眠 / 未开启）。
 * 点开只看这一门语言：状态、内存/休眠/进度；未开启可一键开启，未安装可一键装语言包。
 * 配置（路径覆盖、排除目录）不在这里——底部链到工作区「语言环境」面板。
 */
import { computed, ref, onMounted, onUnmounted } from "vue";
import { lspLangFor } from "@/utils/lspLang";
import { installGuideFor } from "@/lspInstallGuide";
import { useLsp } from "@/composables/useLsp";
import { useLspFileStatus } from "@/composables/useLspFileStatus";
import { useLanguagePacks } from "@/composables/useLanguagePacks";
import { useTabOpeners } from "@/composables/useTabOpeners";
import { formatMemory } from "@/composables/useLspStatus";

const props = defineProps<{ filePath: string; workspaceRoot: string }>();

const lang = computed(() => lspLangFor(props.filePath));
const guide = computed(() => (lang.value ? installGuideFor(lang.value) : undefined));
const shortName = computed(() => guide.value?.shortName ?? lang.value ?? "");
const displayName = computed(() =>
  lang.value === "typescript" ? "TypeScript / JavaScript" : guide.value?.displayName ?? lang.value ?? "",
);

const { enabled, status, note, memory, error, progress, refresh, ensure } = useLspFileStatus(
  () => props.workspaceRoot,
  () => lang.value,
);
const lsp = useLsp();
const packs = useLanguagePacks();
const openers = useTabOpeners();

const open = ref(false);
const busy = ref(false);
const anchorRef = ref<HTMLElement | null>(null);
const popRef = ref<HTMLElement | null>(null);
const popPos = ref({ left: 0, top: 0 });

const pack = computed(() => (lang.value ? packs.packForLang(lang.value) : undefined));
const canInstallPack = computed(
  () => !!pack.value && !pack.value.installed && (status.value === "missing" || status.value === "failed"),
);

const dotClass = computed(() => {
  if (!enabled.value) return "off";
  return status.value;
});

const statusText = computed(() => {
  if (!enabled.value) return "未开启";
  switch (status.value) {
    case "ok": return "就绪";
    case "indexing":
      return progress.value !== undefined ? `索引中… ${Math.round(progress.value)}%` : "索引中…";
    case "missing": return "未安装";
    case "failed": return "启动失败";
    case "sleeping": return "已休眠";
    default: return "未启动";
  }
});

function place() {
  const r = anchorRef.value?.getBoundingClientRect();
  if (!r) return;
  popPos.value = {
    left: Math.max(8, Math.min(r.left, window.innerWidth - 340)),
    top: Math.min(r.bottom + 6, window.innerHeight - 240),
  };
}

function toggle() {
  open.value = !open.value;
  if (open.value) {
    place();
    void refresh();
    void packs.refresh();
  }
}

function onDocDown(e: MouseEvent) {
  const t = e.target as Node;
  if (anchorRef.value?.contains(t) || popRef.value?.contains(t)) return;
  open.value = false;
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape" && open.value) {
    e.preventDefault();
    open.value = false;
  }
}
onMounted(() => {
  document.addEventListener("mousedown", onDocDown);
  document.addEventListener("keydown", onKey);
});
onUnmounted(() => {
  document.removeEventListener("mousedown", onDocDown);
  document.removeEventListener("keydown", onKey);
});

async function enableWorkspace() {
  if (busy.value) return;
  busy.value = true;
  try {
    await lsp.enableLsp(props.workspaceRoot);
    await refresh();
    await ensure();
  } finally {
    busy.value = false;
  }
}

async function installPack() {
  if (!pack.value || busy.value) return;
  busy.value = true;
  try {
    await packs.install(pack.value.id);
    await refresh();
  } finally {
    busy.value = false;
  }
}

async function startServer() {
  if (busy.value) return;
  busy.value = true;
  try {
    await ensure();
  } finally {
    busy.value = false;
  }
}

function openWorkspaceEnv() {
  open.value = false;
  openers.openWorkspaceLanguageEnv(props.workspaceRoot);
}
</script>

<template>
  <span v-if="lang" ref="anchorRef" class="fls-anchor">
    <button
      class="fls-chip"
      :class="{ 'fls-chip--off': !enabled, 'fls-chip--open': open }"
      :aria-expanded="open"
      :aria-label="`${displayName} 语言服务器：${statusText}`"
      v-tooltip="`${displayName} 语言服务器 · ${statusText}`"
      @click.stop="toggle"
    >
      <span class="fls-code">{{ shortName }}</span>
      <span class="st-dot" :class="`st-dot--${dotClass}`" />
      <span class="fls-text">{{ statusText }}</span>
      <svg width="8" height="5" viewBox="0 0 8 5" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M0.5 0.5L4 4L7.5 0.5"/></svg>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="popRef"
        class="fls-pop"
        role="dialog"
        :aria-label="`${displayName} 语言服务器`"
        :style="{ left: `${popPos.left}px`, top: `${popPos.top}px` }"
      >
        <div class="fls-head">
          <div class="fls-head-main">
            <div class="fls-title">{{ displayName }}</div>
            <div class="fls-sub">{{ guide?.serverBinary ?? "语言服务器" }}</div>
          </div>
          <span class="fls-state" :class="`fls-state--${dotClass}`">
            <span class="st-dot" :class="`st-dot--${dotClass}`" />{{ statusText }}
          </span>
        </div>

        <!-- 未开启：默认就是关的，给一句话 + 开启按钮 -->
        <div v-if="!enabled" class="fls-body">
          <div class="fls-note">本工作区的语言服务器未开启。开启后编辑器里可以跳转定义、查找引用、补全；grep 顺带作答也随之生效。</div>
          <div class="fls-actions">
            <button class="fls-btn primary" :disabled="busy" @click="enableWorkspace">
              {{ busy ? "开启中…" : "开启本工作区语言服务器" }}
            </button>
          </div>
        </div>

        <!-- 就绪 -->
        <div v-else-if="status === 'ok'" class="fls-body">
          <div class="fls-meta">
            <span v-if="memory"><span class="k">内存</span> {{ formatMemory(memory) }}</span>
            <span v-if="note"><span class="k">休眠</span> {{ note }}</span>
            <span v-if="!memory && !note" class="k">跳转 / 补全可用</span>
          </div>
        </div>

        <!-- 索引中 -->
        <div v-else-if="status === 'indexing'" class="fls-body">
          <div v-if="progress !== undefined" class="fls-progress"><i :style="{ width: `${Math.max(4, Math.min(100, progress))}%` }" /></div>
          <div class="fls-note">{{ note ?? "正在建索引——此时跳转/补全可能为空，空不代表没有。" }}</div>
          <div v-if="memory" class="fls-meta"><span><span class="k">内存</span> {{ formatMemory(memory) }}</span></div>
        </div>

        <!-- 未安装 / 启动失败 -->
        <div v-else-if="status === 'missing' || status === 'failed'" class="fls-body">
          <div class="fls-err">
            {{ error || (status === "missing" ? `未找到 ${guide?.serverBinary ?? "语言服务器"}。` : "语言服务器启动失败。") }}
          </div>
          <div class="fls-actions">
            <button v-if="canInstallPack && pack" class="fls-btn primary" :disabled="busy" @click="installPack">
              {{ busy || packs.busy.value[pack.id] ? `安装中…${packs.progressText(pack.id)}` : `一键安装 ${pack.name} 语言包` }}
            </button>
            <button v-else class="fls-btn" :disabled="busy" @click="startServer">重试启动</button>
          </div>
          <div v-if="canInstallPack && pack" class="fls-note">装到当前窗口连着的机器；也可在工作区语言环境里手动指定路径。</div>
          <div v-if="pack && packs.errors.value[pack.id]" class="fls-err">{{ packs.errors.value[pack.id] }}</div>
        </div>

        <!-- 已休眠 -->
        <div v-else-if="status === 'sleeping'" class="fls-body">
          <div class="fls-meta"><span class="k">空闲休眠中 · 下次打开文件或跳转时自动唤醒</span></div>
        </div>

        <!-- 开启但尚未拉起 -->
        <div v-else class="fls-body">
          <div class="fls-note">语言服务器还没启动。打开这个文件编辑会自动拉起，也可以现在启动。</div>
          <div class="fls-actions">
            <button class="fls-btn" :disabled="busy" @click="startServer">{{ busy ? "启动中…" : "启动语言服务器" }}</button>
          </div>
        </div>

        <div class="fls-foot">
          <span class="fls-note">只显示这一门语言</span>
          <button class="fls-link" @click="openWorkspaceEnv">工作区语言环境 →</button>
        </div>
      </div>
    </Teleport>
  </span>
</template>

<style scoped>
.fls-anchor { position: relative; display: inline-flex; flex-shrink: 0; }

.fls-chip {
  display: inline-flex; align-items: center; gap: 5px;
  height: 22px; padding: 0 8px;
  font-size: 10.5px; font-family: inherit;
  color: var(--aide-text-secondary);
  background: var(--aide-bg-deep);
  border: 1px solid transparent;
  border-radius: 999px;
  cursor: pointer;
  transition: background var(--aide-ease-t), border-color var(--aide-ease-t), color var(--aide-ease-t);
}
.fls-chip:hover { background: var(--aide-surface-hover); color: var(--aide-text-primary); }
.fls-chip--open { background: var(--aide-surface-active); border-color: var(--aide-border-strong); color: var(--aide-text-primary); }
.fls-chip--off { color: var(--aide-text-muted); }
.fls-code { text-transform: uppercase; font-weight: 600; letter-spacing: .02em; }
.fls-text { white-space: nowrap; }
.fls-chip svg { opacity: .5; flex-shrink: 0; }

.st-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; background: var(--aide-text-muted); }
.st-dot--ok { background: var(--aide-success); }
.st-dot--indexing { background: var(--aide-warning); }
.st-dot--missing, .st-dot--failed { background: var(--aide-danger); }
.st-dot--sleeping { background: transparent; border: 1.5px solid var(--aide-text-muted); width: 7px; height: 7px; }
.st-dot--idle, .st-dot--off { background: var(--aide-text-muted); opacity: .6; }

/* 浮层（Teleport 到 body，fixed 定位） */
.fls-pop {
  position: fixed; z-index: 60; width: 326px;
  background: var(--aide-bg-raised);
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-lg);
  box-shadow: var(--aide-shadow-lg);
  overflow: hidden;
  font-family: inherit;
}
.fls-head { display: flex; align-items: flex-start; gap: 9px; padding: 12px 14px 8px; }
.fls-head-main { min-width: 0; flex: 1; }
.fls-title { font-size: 13px; font-weight: 600; color: var(--aide-text-primary); line-height: 1.35; }
.fls-sub { font-size: 11px; color: var(--aide-text-muted); font-family: var(--aide-font-mono, "Cascadia Code", Consolas, monospace); margin-top: 2px; }
.fls-state { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; white-space: nowrap; padding-top: 2px; color: var(--aide-text-muted); }
.fls-state--ok { color: var(--aide-success); }
.fls-state--indexing { color: var(--aide-warning); }
.fls-state--missing, .fls-state--failed { color: var(--aide-danger); }

.fls-body { padding: 0 14px 10px; display: flex; flex-direction: column; gap: 8px; }
.fls-meta { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 11.5px; color: var(--aide-text-secondary); }
.fls-meta .k { color: var(--aide-text-muted); }
.fls-note { font-size: 11px; line-height: 1.55; color: var(--aide-text-muted); }
.fls-err {
  font-size: 11px; line-height: 1.5; color: var(--aide-danger);
  background: color-mix(in srgb, var(--aide-danger) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--aide-danger) 22%, transparent);
  border-radius: var(--aide-radius-sm); padding: 6px 8px; word-break: break-word;
}
.fls-progress { height: 4px; border-radius: 999px; background: var(--aide-surface-default); overflow: hidden; }
.fls-progress i { display: block; height: 100%; background: var(--aide-accent); border-radius: 999px; transition: width var(--aide-ease-t); }
.fls-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fls-btn {
  font-size: 11.5px; padding: 4px 10px; border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border); background: var(--aide-surface-default);
  color: var(--aide-text-primary); cursor: pointer;
  transition: background var(--aide-ease-t);
}
.fls-btn:hover { background: var(--aide-surface-hover); }
.fls-btn.primary {
  background: var(--aide-accent-gradient); color: var(--aide-text-on-accent);
  border-color: transparent; font-weight: 600;
}
.fls-btn.primary:hover { filter: brightness(1.05); }
.fls-btn:disabled { opacity: .55; cursor: default; }
.fls-foot {
  border-top: 1px solid var(--aide-border-subtle);
  padding: 8px 14px; display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.fls-link { font-size: 11.5px; color: var(--aide-accent); cursor: pointer; background: none; border: none; padding: 0; }
.fls-link:hover { color: var(--aide-accent-hover); text-decoration: underline; }
</style>
