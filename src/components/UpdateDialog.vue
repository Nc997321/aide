<script setup lang="ts">
/**
 * 应用内更新卡片 + 重启交接遮罩（全局单例，挂在 App.vue）。
 *
 * 状态机在 `useUpdate`（下载 / 校验 / 就绪 / 失败）；本组件只负责展示与转发操作。
 * 原型：docs/prototypes/2026-12-28-in-app-update.html。
 * 遮罩根元素挂 `v-overlay-layer`：浏览器原生子视图要让位，键盘也不能穿透。
 */
import { computed, onBeforeUnmount, onMounted } from "vue";
import { openExternal } from "../api";
import { vOverlayLayer } from "../directives/overlayLayer";
import { renderMarkdown } from "../utils/markdown";
import AppLogo from "./AppLogo.vue";
import {
  cleanReleaseNotes,
  formatMB,
  formatReleaseDate,
  progressSummary,
  useUpdate,
  type UpdatePhase,
} from "../composables/useUpdate";

const {
  dialogOpen,
  phase,
  latestVersion,
  currentVersion,
  releaseNotes,
  releaseUrl,
  releasePublishedAt,
  installer,
  downloaded,
  totalBytes,
  bytesPerSec,
  errorMessage,
  errorStage,
  closeUpdateDialog,
  startDownload,
  cancelDownload,
  installUpdate,
} = useUpdate();

const DIALOG_PHASES: UpdatePhase[] = ["available", "downloading", "verifying", "ready", "error"];
const dialogVisible = computed(() => dialogOpen.value && DIALOG_PHASES.includes(phase.value));
const handoffVisible = computed(() => phase.value === "handoff");
const canClose = computed(
  () => phase.value === "available" || phase.value === "ready" || phase.value === "error",
);

const installedSize = computed(() => installer.value?.size ?? 0);
const publishedText = computed(() => formatReleaseDate(releasePublishedAt.value));
const sizeText = computed(() => (installedSize.value > 0 ? `安装包 ${formatMB(installedSize.value)}` : "安装包"));
const fullMeta = computed(() => [publishedText.value, sizeText.value].filter(Boolean).join(" · "));

const notesText = computed(() => cleanReleaseNotes(releaseNotes.value));
const notesHtml = computed(() => (notesText.value ? renderMarkdown(notesText.value) : ""));

const progress = computed(() => {
  const total = totalBytes.value > 0 ? totalBytes.value : installedSize.value;
  return progressSummary(downloaded.value, total, bytesPerSec.value);
});
const verifyingSizeText = computed(() => {
  const total = totalBytes.value || installedSize.value;
  return total > 0 ? `下载完成 · ${formatMB(total)}` : "下载完成";
});

const errorTitle = computed(() => (errorStage.value === "install" ? "安装没有启动" : "下载没有完成"));
const errorSub = computed(() => errorMessage.value || "请稍后重试。");

function onOpenRelease() {
  if (releaseUrl.value) void openExternal(releaseUrl.value);
}

/** 更新说明里的链接一律走系统浏览器，别让卡片所在 WebView 自己跳走。 */
function onNotesClick(e: MouseEvent) {
  const anchor = (e.target as HTMLElement | null)?.closest("a");
  if (!anchor) return;
  e.preventDefault();
  const href = anchor.getAttribute("href") ?? "";
  if (/^https?:\/\//i.test(href)) void openExternal(href);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (!dialogVisible.value || !canClose.value) return;
  e.preventDefault();
  closeUpdateDialog();
}

onMounted(() => window.addEventListener("keydown", onKeyDown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeyDown));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="dialogVisible"
      class="update-dialog-overlay"
      v-overlay-layer
      @click.self="canClose && closeUpdateDialog()"
    >
      <section class="update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-dialog-title">
        <div class="dlg-head">
          <AppLogo :size="22" class="dlg-ico" />
          <h2 id="update-dialog-title" class="dlg-title">Aide 更新</h2>
          <button
            v-if="canClose"
            class="dlg-close"
            type="button"
            aria-label="关闭"
            @click="closeUpdateDialog"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div class="ver-row">
          <span class="ver-chip">v{{ currentVersion }}</span>
          <span class="ver-arrow">→</span>
          <span class="ver-chip new">{{ latestVersion }}</span>
          <span class="ver-meta">{{ phase === "available" ? fullMeta : sizeText }}</span>
        </div>

        <!-- 发现更新 -->
        <template v-if="phase === 'available'">
          <div class="notes">
            <div class="notes-label">这一版带来</div>
            <div
              v-if="notesText"
              class="notes-md msg-text"
              v-html="notesHtml"
              @click="onNotesClick"
            ></div>
            <div v-else class="notes-empty">官方发布页有完整改动记录。</div>
            <button class="link-btn" type="button" @click="onOpenRelease">
              查看完整更新说明
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </button>
          </div>
          <div class="dlg-actions">
            <button class="btn btn-ghost" type="button" @click="closeUpdateDialog">稍后</button>
            <button class="btn btn-primary" type="button" @click="startDownload">下载并安装</button>
          </div>
        </template>

        <!-- 下载中 -->
        <template v-else-if="phase === 'downloading'">
          <div class="prog">
            <div class="prog-head">
              <span>正在下载更新…</span>
              <span class="prog-pct">{{ progress.percent }}%</span>
            </div>
            <div class="prog-track">
              <div class="prog-fill" :style="{ width: `${progress.percent}%` }"></div>
            </div>
            <div class="prog-meta">
              <span>{{ progress.bytesText }}</span>
              <span>{{ progress.speedText || "正在计算速度…" }}</span>
            </div>
          </div>
          <p class="prog-note">下载完成后会自动校验安装包，校验通过后才会安装。</p>
          <div class="dlg-actions">
            <button class="btn btn-ghost" type="button" @click="cancelDownload">取消下载</button>
          </div>
        </template>

        <!-- 校验中 -->
        <template v-else-if="phase === 'verifying'">
          <div class="prog">
            <div class="prog-head">
              <span>正在校验安装包…</span>
              <span class="prog-pct">100%</span>
            </div>
            <div class="prog-track">
              <div class="prog-fill prog-fill--verify" style="width: 100%"></div>
            </div>
            <div class="prog-meta">
              <span>{{ verifyingSizeText }}</span>
              <span>SHA-256</span>
            </div>
          </div>
          <p class="prog-note">正在核对下载文件的完整性，稍等片刻。</p>
        </template>

        <!-- 已就绪 -->
        <template v-else-if="phase === 'ready'">
          <div class="state-card ok">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
            <div>
              <div class="state-title">更新已就绪</div>
              <div class="state-sub">安装包已下载并通过 SHA-256 校验。重启后 Aide 会关闭，安装完成后自动重新打开。</div>
            </div>
          </div>
          <div class="dlg-actions">
            <button class="btn btn-ghost" type="button" @click="closeUpdateDialog">稍后</button>
            <button class="btn btn-primary" type="button" @click="installUpdate">重启并安装</button>
          </div>
        </template>

        <!-- 下载 / 安装失败 -->
        <template v-else>
          <div class="state-card err">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div>
              <div class="state-title">{{ errorTitle }}</div>
              <div class="state-sub">{{ errorSub }}</div>
            </div>
          </div>
          <div class="dlg-actions">
            <button class="btn btn-ghost" type="button" @click="closeUpdateDialog">关闭</button>
            <button class="btn btn-primary" type="button" @click="startDownload">重试下载</button>
          </div>
        </template>
      </section>
    </div>

    <div v-if="handoffVisible" class="update-handoff-overlay" v-overlay-layer>
      <AppLogo :size="44" class="handoff-ico" />
      <h2 class="handoff-title">正在重启 Aide…</h2>
      <p class="handoff-sub">
        Aide 会在安装完成后自动重新打开，请不要手动启动。<br />
        正在运行的会话会随 Aide 一起暂停，重新打开后可继续。
      </p>
      <div class="handoff-bar" aria-hidden="true"><i></i></div>
    </div>
  </Teleport>
</template>

<style scoped>
.update-dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  background: var(--aide-bg-overlay);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
  animation: update-fade-in 0.12s ease;
}
@keyframes update-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

.update-dialog {
  position: relative;
  width: 452px;
  max-width: 100%;
  max-height: calc(100vh - 36px);
  overflow: auto;
  padding: 18px 20px;
  background: linear-gradient(180deg, var(--aide-bg-raised), var(--aide-bg-base));
  border: 1px solid var(--aide-border-strong);
  border-radius: var(--aide-radius-lg);
  box-shadow: var(--aide-shadow-lg), var(--aide-highlight-inset);
  backdrop-filter: var(--aide-surface-blur);
  -webkit-backdrop-filter: var(--aide-surface-blur);
  animation: update-dialog-in 0.15s var(--aide-ease);
}
@keyframes update-dialog-in {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: scale(1); }
}

.dlg-head {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 12px;
}
.dlg-ico {
  flex: none;
  border-radius: 5px;
}
.dlg-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--aide-text-primary);
}
.dlg-close {
  flex: none;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-muted);
  cursor: pointer;
  transition: background 0.1s, color 0.1s;
}
.dlg-close:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.ver-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 7px;
  margin-bottom: 13px;
}
.ver-chip {
  font-family: var(--aide-font-mono);
  font-size: 11.5px;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  color: var(--aide-text-secondary);
  font-variant-numeric: tabular-nums;
}
.ver-chip.new {
  color: var(--aide-accent);
  background: var(--aide-accent-subtle);
  border-color: color-mix(in srgb, var(--aide-accent) 30%, transparent);
  font-weight: 600;
}
.ver-arrow {
  font-size: 11px;
  color: var(--aide-text-muted);
}
.ver-meta {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--aide-text-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.notes {
  padding: 11px 12px 10px;
  background: color-mix(in srgb, var(--aide-bg-deep) 58%, transparent);
  border: 1px solid var(--aide-border-subtle);
  border-radius: var(--aide-radius-md);
  box-shadow: var(--aide-shadow-inset);
}
.notes-label {
  margin-bottom: 7px;
  font-size: 11px;
  letter-spacing: 0.05em;
  color: var(--aide-text-muted);
}
.notes-empty {
  font-size: 12px;
  line-height: 1.6;
  color: var(--aide-text-muted);
}
.notes-md {
  max-height: 230px;
  overflow-y: auto;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--aide-text-secondary);
  scrollbar-width: thin;
}
.notes-md :deep(h1),
.notes-md :deep(h2),
.notes-md :deep(h3) {
  margin: 10px 0 4px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--aide-text-primary);
}
.notes-md :deep(h1:first-child),
.notes-md :deep(h2:first-child),
.notes-md :deep(h3:first-child) {
  margin-top: 0;
}
.notes-md :deep(p) {
  margin: 0 0 6px;
}
.notes-md :deep(ul),
.notes-md :deep(ol) {
  margin: 4px 0;
  padding-left: 18px;
}
.notes-md :deep(li) {
  margin: 2px 0;
}
.notes-md :deep(li::marker) {
  color: color-mix(in srgb, var(--aide-accent) 75%, transparent);
}
.notes-md :deep(a) {
  color: var(--aide-accent);
}
.link-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 9px;
  padding: 0;
  background: none;
  border: none;
  font-family: inherit;
  font-size: 12px;
  color: var(--aide-accent);
  cursor: pointer;
}
.link-btn:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.prog {
  margin-top: 2px;
}
.prog-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
  font-size: 12.5px;
  color: var(--aide-text-primary);
}
.prog-pct {
  font-family: var(--aide-font-mono);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.prog-track {
  height: 6px;
  border-radius: 999px;
  background: var(--aide-bg-deep);
  box-shadow: var(--aide-shadow-inset);
  overflow: hidden;
}
.prog-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--aide-accent-gradient);
  transition: width 0.14s linear;
}
.prog-fill--verify {
  animation: update-prog-pulse 1s ease-in-out infinite;
}
@keyframes update-prog-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
.prog-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 10px;
  margin-top: 8px;
  font-family: var(--aide-font-mono);
  font-size: 11px;
  color: var(--aide-text-muted);
  font-variant-numeric: tabular-nums;
}
.prog-note {
  margin: 11px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--aide-text-muted);
}

.state-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  border-radius: var(--aide-radius-md);
  border: 1px solid var(--aide-border);
}
.state-card > svg {
  flex: none;
  margin-top: 1px;
}
.state-card.ok {
  border-color: color-mix(in srgb, var(--aide-success) 28%, var(--aide-border));
  background: color-mix(in srgb, var(--aide-success) 7%, transparent);
}
.state-card.ok > svg {
  color: var(--aide-success);
}
.state-card.err {
  border-color: color-mix(in srgb, var(--aide-danger) 28%, var(--aide-border));
  background: color-mix(in srgb, var(--aide-danger) 7%, transparent);
}
.state-card.err > svg {
  color: var(--aide-danger);
}
.state-title {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--aide-text-primary);
}
.state-sub {
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--aide-text-secondary);
}

.dlg-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 15px;
  border-radius: var(--aide-radius-md);
  border: 1px solid transparent;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all var(--aide-ease-t);
}
.btn-ghost {
  background: transparent;
  color: var(--aide-text-secondary);
}
.btn-ghost:hover {
  background: var(--aide-surface-default);
  color: var(--aide-text-primary);
}
.btn-primary {
  background: var(--aide-accent-gradient);
  border-color: var(--aide-border-strong);
  color: var(--aide-text-on-accent);
  font-weight: 600;
  box-shadow: var(--aide-shadow-sm), var(--aide-highlight-inset);
}
.btn-primary:hover {
  filter: brightness(1.07);
}
.btn-primary:active {
  filter: brightness(0.97);
}

/* ── 重启交接（退出前的整窗遮罩） ── */
.update-handoff-overlay {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 28px;
  text-align: center;
  background: linear-gradient(180deg, var(--aide-bg-base), var(--aide-bg-deep));
  animation: update-fade-in 0.2s ease;
}
.handoff-ico {
  border-radius: 10px;
  box-shadow: var(--aide-shadow-md);
}
.handoff-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--aide-text-primary);
}
.handoff-sub {
  margin: 0;
  max-width: 31em;
  font-size: 12.5px;
  line-height: 1.75;
  color: var(--aide-text-secondary);
}
.handoff-bar {
  width: 160px;
  height: 2px;
  margin-top: 2px;
  border-radius: 999px;
  background: var(--aide-surface-default);
  overflow: hidden;
}
.handoff-bar i {
  display: block;
  width: 40%;
  height: 100%;
  border-radius: inherit;
  background: var(--aide-accent);
  animation: update-handoff-slide 1.25s ease-in-out infinite;
}
@keyframes update-handoff-slide {
  from { transform: translateX(-110%); }
  to { transform: translateX(260%); }
}

@media (prefers-reduced-motion: reduce) {
  .update-dialog-overlay,
  .update-dialog,
  .update-handoff-overlay {
    animation: none;
  }
  .prog-fill--verify {
    animation: none;
  }
  .handoff-bar i {
    animation: none;
    transform: translateX(0);
  }
}
</style>
