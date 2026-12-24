<script setup lang="ts">
/**
 * 设置 › Java / 运行：工作区 JDK 选择 + 机器级 JDK 注册表（扫描 / 手动添加 / 移除）。
 *
 * 从标题栏「语言环境」面板的 JDK 区块迁来（2026-12-24 语言环境入口改版）：JDK 是给
 * 运行配置启动进程用的（JAVA_HOME 注入），与语言服务器无关，不该藏在 LSP 面板里。
 * 一个工作区 = 一个 JDK（Maven/Gradle 反应堆只有一个启动 JDK，per-module 是错误粒度）；
 * 注册表所有工作区共享。
 */
import { computed, ref, watch } from "vue";
import { useWorkspaceJdk } from "@/composables/useWorkspaceJdk";
import { useSettings } from "@/composables/useSettings";
import { api } from "@/api";
import type { JdkEntry } from "@/types";
import ThemedSelect from "../ThemedSelect.vue";
import AInput from "@/ui/AInput.vue";

const { jdkHome, setJdk } = useWorkspaceJdk();
const { settings, setJdkRegistry } = useSettings();

/** 工作区 JDK 选择器选项：(系统默认) + 注册表条目 + 存量临时项（选中项已被
 *  移出注册表时显示「不在注册表」，防选择凭空消失——JDK 仍在磁盘上，注入仍有效）。 */
const jdkOptions = computed(() => {
  const opts = [{ value: "", label: "(系统默认)" }];
  const registry = settings.jdkRegistry ?? [];
  for (const e of registry) opts.push({ value: e.path, label: `${e.name} · Java ${e.version}` });
  if (jdkHome.value && !registry.some((e) => e.path === jdkHome.value)) {
    opts.push({ value: jdkHome.value, label: `${jdkHome.value}（不在注册表）` });
  }
  return opts;
});
function onPickWorkspaceJdk(path: string) {
  void setJdk(path);
}

const jdkEntries = computed<JdkEntry[]>(() => settings.jdkRegistry ?? []);

const jdkScanning = ref(false);
const jdkScanMsg = ref("");
const jdkScanMsgKind = ref<"ok" | "err">("ok");
const manualOpen = ref(false);
const manualPath = ref("");
const manualName = ref("");
const jdkResolving = ref(false);

async function scanJdks() {
  jdkScanning.value = true;
  jdkScanMsg.value = "";
  try {
    const found = await api.scanJdks();
    // 按 path 去重合并：扫描结果覆盖同 path 条目（版本可能更新），保留扫描未覆盖的手动条目
    const byPath = new Map<string, JdkEntry>();
    for (const e of jdkEntries.value) byPath.set(e.path, e);
    for (const e of found) byPath.set(e.path, e);
    const merged = Array.from(byPath.values());
    await setJdkRegistry(merged);
    jdkScanMsgKind.value = "ok";
    jdkScanMsg.value = `扫描完成，发现 ${found.length} 个 JDK（共 ${merged.length} 个已登记）`;
  } catch (e) {
    jdkScanMsgKind.value = "err";
    jdkScanMsg.value = `扫描失败：${e}`;
  } finally {
    jdkScanning.value = false;
  }
}

async function addManualJdk() {
  const p = manualPath.value.trim();
  if (!p) return;
  jdkResolving.value = true;
  try {
    const resolved = await api.resolveJdk(p);
    if (!resolved) {
      jdkScanMsgKind.value = "err";
      jdkScanMsg.value = `未在 ${p} 找到有效的 JDK（缺少 release 文件）`;
      return;
    }
    // 用户给名优先，否则用解析出的目录名
    const name = manualName.value.trim() || resolved.name;
    const entry: JdkEntry = { name, version: resolved.version, path: resolved.path };
    // 同 path 替换，避免重复
    const filtered = jdkEntries.value.filter((e) => e.path !== entry.path);
    await setJdkRegistry([...filtered, entry]);
    manualPath.value = "";
    manualName.value = "";
    manualOpen.value = false;
    jdkScanMsgKind.value = "ok";
    jdkScanMsg.value = `已添加 ${name}（Java ${resolved.version}）`;
  } catch (e) {
    jdkScanMsgKind.value = "err";
    jdkScanMsg.value = `添加失败：${e}`;
  } finally {
    jdkResolving.value = false;
  }
}

async function removeJdk(path: string) {
  await setJdkRegistry(jdkEntries.value.filter((e) => e.path !== path));
}

// 换工作区：清掉上一轮的扫描提示与手动表单
watch(jdkHome, () => {
  jdkScanMsg.value = "";
  manualOpen.value = false;
});
</script>

<template>
  <div class="jdk-settings">
    <div class="jdk-field">
      <label class="jdk-label">本工作区 JDK</label>
      <ThemedSelect
        :model-value="jdkHome"
        :options="jdkOptions"
        block
        @update:model-value="onPickWorkspaceJdk"
      />
      <span class="jdk-hint">
        {{ jdkEntries.length > 0
          ? "该工作区所有运行配置共享，启动时注入 JAVA_HOME（系统全局不变）"
          : "未登记 JDK 时只能选择系统默认——先扫描或手动添加：" }}
      </span>
    </div>

    <div class="jdk-field">
      <div class="jdk-head">
        <label class="jdk-label">JDK 注册表（机器级）</label>
        <span v-if="jdkEntries.length > 0" class="jdk-count">{{ jdkEntries.length }}</span>
        <button class="jdk-scan-link" :disabled="jdkScanning" @click="scanJdks">
          <svg v-if="jdkScanning" class="jdk-spin" width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M6 1.5a4.5 4.5 0 1 0 4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          {{ jdkScanning ? "扫描中…" : jdkEntries.length > 0 ? "重新扫描" : "扫描本机 JDK" }}
        </button>
      </div>
      <span class="jdk-hint">所有工作区共享同一份 JDK 清单；工作区 JDK 从这里选。扫描 / 手动添加 / 移除只改这份清单。</span>

      <div v-if="jdkEntries.length > 0" class="jdk-list">
        <div
          v-for="jdk in jdkEntries" :key="jdk.path"
          class="jdk-item" :class="{ 'active-ws': jdk.path === jdkHome }"
        >
          <div class="jdk-item-line1">
            <span class="jdk-item-name">{{ jdk.name }}</span>
            <span class="jdk-item-version">Java {{ jdk.version }}</span>
            <span v-if="jdk.path === jdkHome" class="jdk-item-inuse">● 本工作区</span>
            <button class="jdk-remove" v-tooltip="'移除'" @click="removeJdk(jdk.path)">✕</button>
          </div>
          <span class="jdk-item-path" v-tooltip="jdk.path">{{ jdk.path }}</span>
        </div>
      </div>
      <div v-else class="jdk-empty">还没有登记 JDK——点上方「扫描本机 JDK」，或在下方手动添加一个路径。</div>

      <div v-if="jdkScanMsg" class="jdk-scan-msg" :class="jdkScanMsgKind">{{ jdkScanMsg }}</div>

      <button v-if="!manualOpen" class="jdk-manual-toggle" @click="manualOpen = true">＋ 手动添加 JDK…</button>
      <div v-else class="jdk-manual-form">
        <div class="jdk-manual-row">
          <AInput unstyled
            v-model="manualPath"
            class="jdk-input"
            placeholder="JDK home 路径，如 C:\Program Files\Java\jdk-21"
            @keydown.enter="addManualJdk"
          />
        </div>
        <div class="jdk-manual-row">
          <AInput unstyled
            v-model="manualName"
            class="jdk-input"
            placeholder="名称（可空，默认取目录名）"
            @keydown.enter="addManualJdk"
          />
          <button
            class="jdk-add-btn"
            :disabled="jdkResolving || !manualPath.trim()"
            @click="addManualJdk"
          >{{ jdkResolving ? "校验中…" : "添加" }}</button>
          <button class="jdk-cancel-btn" @click="manualOpen = false">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.jdk-settings { display: flex; flex-direction: column; gap: 22px; }
.jdk-field { display: flex; flex-direction: column; gap: 8px; }
.jdk-label { font-size: 12.5px; font-weight: 600; color: var(--aide-text-primary); }
.jdk-hint { font-size: 11px; line-height: 1.55; color: var(--aide-text-muted); }
.jdk-head { display: flex; align-items: center; gap: 8px; }
.jdk-count { font-size: 10.5px; color: var(--aide-text-muted); font-variant-numeric: tabular-nums; }
.jdk-scan-link {
  margin-left: auto; display: inline-flex; align-items: center; gap: 5px;
  font-size: 11.5px; color: var(--aide-accent); background: none; border: none; cursor: pointer; padding: 0;
}
.jdk-scan-link:hover { color: var(--aide-accent-hover); text-decoration: underline; }
.jdk-scan-link:disabled { opacity: .6; cursor: default; }
.jdk-spin { animation: jdk-spin 1s linear infinite; }
@keyframes jdk-spin { to { transform: rotate(360deg); } }

.jdk-list { display: flex; flex-direction: column; gap: 5px; }
.jdk-item {
  display: flex; flex-direction: column; gap: 2px;
  padding: 7px 10px; border-radius: var(--aide-radius-md);
  background: var(--aide-surface-default); border: 1px solid var(--aide-border-subtle);
}
.jdk-item.active-ws { border-color: var(--aide-border-strong); }
.jdk-item-line1 { display: flex; align-items: center; gap: 7px; font-size: 12px; }
.jdk-item-name { font-weight: 600; color: var(--aide-text-primary); }
.jdk-item-version { font-size: 11px; color: var(--aide-text-secondary); font-variant-numeric: tabular-nums; }
.jdk-item-inuse { font-size: 10.5px; color: var(--aide-accent); }
.jdk-remove { margin-left: auto; background: none; border: none; color: var(--aide-text-muted); cursor: pointer; font-size: 11px; padding: 0 2px; }
.jdk-remove:hover { color: var(--aide-danger); }
.jdk-item-path {
  font-size: 10.5px; color: var(--aide-text-muted);
  font-family: var(--aide-font-mono, "Cascadia Code", Consolas, monospace);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.jdk-empty { font-size: 11.5px; color: var(--aide-text-muted); padding: 7px 10px; border: 1px dashed var(--aide-border); border-radius: var(--aide-radius-md); }
.jdk-scan-msg { font-size: 11.5px; line-height: 1.5; }
.jdk-scan-msg.ok { color: var(--aide-success); }
.jdk-scan-msg.err { color: var(--aide-danger); }
.jdk-manual-toggle { align-self: flex-start; font-size: 11.5px; color: var(--aide-accent); background: none; border: none; cursor: pointer; padding: 0; }
.jdk-manual-toggle:hover { color: var(--aide-accent-hover); text-decoration: underline; }
.jdk-manual-form { display: flex; flex-direction: column; gap: 6px; }
.jdk-manual-row { display: flex; align-items: center; gap: 6px; }
.jdk-input {
  flex: 1; min-width: 0; height: 26px; border-radius: var(--aide-radius-sm);
  background: var(--aide-surface-default); border: 1px solid var(--aide-border);
  padding: 0 8px; font-size: 11.5px; color: var(--aide-text-primary);
  font-family: var(--aide-font-mono, "Cascadia Code", Consolas, monospace);
}
.jdk-add-btn, .jdk-cancel-btn {
  font-size: 11px; padding: 4px 9px; border-radius: var(--aide-radius-sm);
  border: 1px solid var(--aide-border); background: var(--aide-surface-default);
  color: var(--aide-text-secondary); cursor: pointer; white-space: nowrap;
}
.jdk-add-btn:hover { background: var(--aide-surface-hover); color: var(--aide-text-primary); }
.jdk-add-btn:disabled { opacity: .55; cursor: default; }
.jdk-cancel-btn { border-color: transparent; background: none; }
.jdk-cancel-btn:hover { color: var(--aide-text-primary); }
</style>
