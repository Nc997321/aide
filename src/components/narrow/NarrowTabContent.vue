<script setup lang="ts">
/**
 * 窄标签内容分发：按 kind + 归属渲染对应面板。
 * 归属不存在/会话已关/空白会话未开始时给明确空态（标签仍由用户手动关）。
 */
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { NarrowTabItem } from "../../composables/paneLayout/narrow";
import { usePaneLayout } from "../../composables/usePaneLayout";
import { useNarrowTabs } from "../../composables/useNarrowTabs";
import { useConversationChanges } from "../../composables/useConversationChanges";
import { useApps } from "../../composables/useApps";
import { useFileTreeReveal } from "../../composables/useFileTreeReveal";
import { useTabOpeners } from "../../composables/useTabOpeners";
import FileTree from "../FileTree.vue";
import ChangeLogPanel from "../ChangeLogPanel.vue";
import GitPanel from "../GitPanel.vue";
import SearchPanel from "../SearchPanel.vue";
import PermissionsPanel from "../permissions/PermissionsPanel.vue";
import CallHierarchyPanel from "../callhierarchy-panel/CallHierarchyPanel.vue";
import AppPanel from "../apps/AppPanel.vue";

const props = defineProps<{ tab: NarrowTabItem }>();
const pl = usePaneLayout();
const narrow = useNarrowTabs();
const openers = useTabOpeners();
const apps = useApps();

const scope = computed(() => props.tab.scope);
const wsPath = computed(() => scope.value.wsPath ?? "");
const wsKey = computed(() => scope.value.wsKey || wsPath.value);
const wsLabel = computed(() => scope.value.wsLabel ?? "");
const sessionId = computed(() => scope.value.sessionId ?? "");
const pendingTabId = computed(() => scope.value.pendingTabId ?? "");

/** 变更标签：会话级投影（关会话后数据仍在 tracker 里；工作区根用打开时的快照）。 */
const changes = useConversationChanges(
  () => (props.tab.kind === "changes" ? sessionId.value : ""),
  () => (props.tab.kind === "changes" ? wsPath.value || undefined : undefined),
);

const sessionClosed = computed(() => !!sessionId.value && !pl.hasSessionTab(sessionId.value));
const pendingAlive = computed(() => !!pendingTabId.value && pl.hasTab(pendingTabId.value));
const appTitle = computed(() => scope.value.title || "应用");

/** 窄应用：按 id 找当前应用清单。 */
const app = computed(() => (props.tab.kind === "app" ? apps.apps.value.find((a) => a.id === scope.value.appId) ?? null : null));

/** 文件树定位（FileViewer 的「在文件树中查看」路由到归属匹配的这棵树）。 */
const fileTreeRef = ref<InstanceType<typeof FileTree> | null>(null);
const reveal = useFileTreeReveal();
function consumeReveal() {
  if (props.tab.kind !== "files" || !wsPath.value) return;
  const path = reveal.takeFileTreeReveal(wsPath.value);
  if (!path) return;
  void nextTick(() => fileTreeRef.value?.revealFile(path));
}
watch(() => reveal.pending.value, consumeReveal);
onMounted(consumeReveal);

function onSwitchWorkspace(wsKey: string) {
  openers.switchFilesWorkspaceTo(wsKey);
}
</script>

<template>
  <div class="narrow-content" :class="`narrow-content--${tab.kind}`">
    <!-- 文件树（工作区级） -->
    <template v-if="tab.kind === 'files'">
      <FileTree
        v-if="wsPath"
        ref="fileTreeRef"
        :workspace-key="wsKey"
        :workspace-path="wsPath"
        :workspace-label="wsLabel"
        @switch-workspace="onSwitchWorkspace"
      />
      <div v-else class="narrow-empty">这个文件树没有归属的工作区了，仍可由你手动关闭。</div>
    </template>

    <!-- 变更（会话级） -->
    <template v-else-if="tab.kind === 'changes'">
      <template v-if="sessionId">
        <div v-if="sessionClosed" class="narrow-note">会话已关闭，下面是保留的变更记录</div>
        <ChangeLogPanel
          class="narrow-panel"
          :session-id="sessionId"
          :ws-path="wsPath || undefined"
          :rounds="changes.rounds.value"
          :revert-round="changes.revertRound"
          :revert-single-file="changes.revertSingleFile"
          :revert-file-globally="changes.revertFileGlobally"
        />
      </template>
      <div v-else-if="pendingAlive" class="narrow-empty">
        会话还没开始，暂无变更。发送第一条消息后，这里按轮记录改动。
      </div>
      <div v-else class="narrow-empty">这场会话还没开始就被关闭了，没有留下变更记录。</div>
    </template>

    <!-- Git（工作区级） -->
    <template v-else-if="tab.kind === 'git'">
      <GitPanel v-if="wsPath" class="narrow-panel" :workspace-path="wsPath" :workspace-key="wsKey" />
      <div v-else class="narrow-empty">这个 Git 标签没有归属的工作区了。</div>
    </template>

    <!-- 搜索（工作区级） -->
    <template v-else-if="tab.kind === 'search'">
      <SearchPanel v-if="wsPath" class="narrow-panel" :workspace-path="wsPath" />
      <div v-else class="narrow-empty">这个搜索标签没有归属的工作区了。</div>
    </template>

    <!-- 权限（工作区级） -->
    <template v-else-if="tab.kind === 'permissions'">
      <PermissionsPanel v-if="wsPath" class="narrow-panel" :workspace-path="wsPath" />
      <div v-else class="narrow-empty">这个权限标签没有归属的工作区了。</div>
    </template>

    <!-- 调用层级（工作区级） -->
    <template v-else-if="tab.kind === 'callhierarchy'">
      <CallHierarchyPanel class="narrow-panel" />
    </template>

    <!-- 窄应用（应用级） -->
    <template v-else-if="tab.kind === 'app'">
      <AppPanel v-if="app" :app="app" :workspace-root="wsPath" class="narrow-panel" />
      <div v-else class="narrow-empty">应用「{{ appTitle }}」已卸载或当前不可用，仍可由你手动关闭。</div>
    </template>
  </div>
</template>

<style scoped>
.narrow-content {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.narrow-panel {
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.narrow-empty {
  padding: 16px 10px;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--aide-text-muted);
}

.narrow-note {
  flex: none;
  margin: 8px 8px 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border-subtle);
  font-size: 11px;
  line-height: 1.5;
  color: var(--aide-text-muted);
}
</style>
