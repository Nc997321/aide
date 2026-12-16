<script setup lang="ts">
import AInput from "@/ui/AInput.vue";
import { ref, computed, onMounted, watch } from "vue";
import { useMarketplace } from "../../composables/useMarketplace";
import { useLanguagePacks } from "../../composables/useLanguagePacks";
import { api, openExternal } from "../../api";
import MarketplacePluginCard from "./MarketplacePluginCard.vue";
import LanguagePackCard from "./LanguagePackCard.vue";
import MarketplaceApps from "./MarketplaceApps.vue";
import Icon from "../Icon.vue";

const props = defineProps<{
  /** 当前工作区：探测它用到哪些语言，对应的语言包标「当前项目在用」并置顶。 */
  workspaceRoot?: string;
}>();

const emit = defineEmits<{
  "go-settings": [];
  close: [];
}>();

const {
  sources,
  plugins,
  filteredPlugins,
  allEntries,
  featuredPlugins,
  hiddenCount,
  installedPlugins,
  loading,
  error,
  errorActions,
  searchQuery,
  fetchSources,
  fetchPlugins,
  refreshInstalled,
  setSourceEnabled,
  refreshSource,
  getInstalled,
  closePanel,
  requestedCategory,
} = useMarketplace();

const languagePacks = useLanguagePacks();
/** 当前工作区探测到的语言（lspDetectLanguages 的键：typescript / python / rust…）。 */
const detectedLangs = ref<string[]>([]);

async function detectLangs() {
  const root = props.workspaceRoot;
  if (!root) {
    detectedLangs.value = [];
    return;
  }
  try {
    detectedLangs.value = await api.lspDetectLanguages(root);
  } catch {
    detectedLangs.value = [];
  }
}
watch(() => props.workspaceRoot, () => void detectLangs());

function packInUse(langs: string[]): boolean {
  return langs.some((l) => detectedLangs.value.includes(l));
}

/** 语言包：当前项目在用的置顶；搜索词同样作用于名称 / 服务器名 / 介绍。 */
const visiblePacks = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return [...languagePacks.packs.value]
    .filter((p) => !q || [p.name, p.server, p.summary].some((t) => t.toLowerCase().includes(q)))
    .sort((a, b) => Number(packInUse(b.langs)) - Number(packInUse(a.langs)));
});

/** 推荐首页上方的提示栏：当前项目在用、但还没装的语言包。 */
const suggestedPacks = computed(() =>
  languagePacks.packs.value.filter((p) => packInUse(p.langs) && !p.installed),
);

const activeCategory = ref("all");
const section = ref<"apps" | "plugins" | "langpacks">("apps");
const showHidden = ref(false);
const sourcesRef = ref<HTMLElement | null>(null);
const highlightSources = ref(false);

onMounted(async () => {
  takeRequestedCategory();
  void languagePacks.refresh();
  void detectLangs();
  await fetchSources();
  await Promise.all([fetchPlugins(), refreshInstalled()]);
  // Agent 插件有精选内容时默认展示推荐分类。
  if (featuredPlugins.value.length > 0 && activeCategory.value === "all") {
    activeCategory.value = "featured";
  }
});

function takeRequestedCategory() {
  const cat = requestedCategory.value;
  if (!cat) return;
  if (cat === "apps" || cat === "langpacks" || cat === "plugins") section.value = cat;
  else {
    section.value = "plugins";
    activeCategory.value = cat;
  }
  requestedCategory.value = null;
}
// 市场已经开着时再被要求跳分类（面板里又点了一次入口）
watch(requestedCategory, () => void takeRequestedCategory());

// 插件开发文档（Hero 横幅入口）
function openPluginDevDocs() {
  void openExternal("https://code.claude.com/docs/en/create-plugins");
}

function handleAction(kind: string) {
  switch (kind) {
    case "retry":
      fetchPlugins();
      break;
    case "go-proxy-settings":
      emit("go-settings");
      break;
    case "go-marketplace-settings":
      sourcesRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
      highlightSources.value = true;
      setTimeout(() => { highlightSources.value = false; }, 1000);
      break;
  }
}

function sourceLabel(id: string): string {
  switch (id) {
    case "claude-plugins-official":
      return "Anthropic 官方";
    case "claude-community":
      return "社区";
    default:
      return id;
  }
}

function countOf(sourceId: string): number {
  return plugins.value.filter((p) => p.sourceId === sourceId).length;
}

const categoryLabelMap: Record<string, string> = {
  "cat-external": "外部集成",
  "cat-code": "代码智能",
  "cat-dev": "开发工作流",
  "cat-security": "安全",
  "cat-style": "输出样式",
  "cat-agent": "Agent",
  "cat-mcp": "MCP",
  "cat-hook": "Hook",
  "cat-skill": "Skill",
  "cat-tool": "工具",
  "cat-utility": "实用工具",
  "cat-integration": "集成",
  "cat-workflow": "工作流",
};

function categoryLabel(key: string): string {
  return categoryLabelMap[key] || key;
}

// 展示集中已安装的数量：与「已安装」视图实际显示条数一致。
// 基于 allEntries（目录条目 + 合成本地条目），local 市场/禁用源的已装项也算。
const installedVisibleCount = computed(() =>
  allEntries.value.filter((p) => getInstalled(p.marketName, p.name)).length,
);

const categories = computed(() => {
  const map = new Map<string, number>();
  for (const p of allEntries.value) {
    if (p.category) {
      map.set(p.category, (map.get(p.category) || 0) + 1);
    }
  }
  const entries = Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => ({ key, label: categoryLabel(key), count }));
  const all = [
    { key: "all", label: "全部", count: allEntries.value.length },
    ...entries,
  ];
  // 0 安装时不占位（面板空间有限）；「已安装」作为伪分类置于最前，单选互斥。
  if (installedVisibleCount.value > 0) {
    all.unshift({ key: "installed", label: "已安装", count: installedVisibleCount.value });
  }
  // 「推荐」伪分类（精选推荐视图）置于最前，仅在有精选插件时出现。
  if (featuredPlugins.value.length > 0) {
    all.unshift({ key: "featured", label: "推荐", count: featuredPlugins.value.length });
  }
  return all;
});

// 右侧栏「热门标签」：真实分类按插件数排序取前 8（不含伪分类），点击跳转分类。
const sideTags = computed(() =>
  categories.value
    .filter((c) => !["featured", "installed", "all"].includes(c.key))
    .slice(0, 8),
);

// 推荐视图 = Hero + 精选网格；搜索时回退到普通列表（在结果里找，不把精选当面罩）。
const showFeaturedHome = computed(
  () =>
    activeCategory.value === "featured" &&
    searchQuery.value.trim() === "" &&
    !loading.value,
);

const visiblePlugins = computed(() => {
  const cat = activeCategory.value;
  if (cat === "installed") {
    return filteredPlugins.value.filter((p) => getInstalled(p.marketName, p.name));
  }
  let result = filteredPlugins.value;
  // featured 是伪分类：搜索时按「全部」处理，不按 category 字段过滤。
  if (cat !== "all" && cat !== "featured") {
    result = result.filter((p) => p.category === cat);
  }
  return result;
});

const enabledCount = computed(() => {
  let count = 0;
  for (const [, plugin] of installedPlugins.value) {
    if (plugin.enabled) count++;
  }
  return count;
});
</script>

<template>
  <div class="marketplace-tab">
    <!-- Error banner -->
    <div v-if="section === 'plugins' && error" class="error-banner">
      <div class="error-body">
        <span class="error-text">{{ error }}</span>
        <div class="error-actions">
          <button
            v-for="action in errorActions"
            :key="action.kind"
            class="error-btn"
            :class="{ 'error-btn-primary': action.kind !== 'retry' }"
            @click="handleAction(action.kind)"
          >{{ action.label }}</button>
        </div>
      </div>
    </div>

    <div class="main-head">
      <div class="row">
        <div>
          <h1>Aide 市场</h1>
        </div>
        <div class="head-right">
          <div class="search">
            <span class="ic">⌕</span>
            <AInput unstyled v-model="searchQuery" placeholder="搜索名称或描述…" />
          </div>
          <!-- 关闭 = 主区切回聊天（与记忆观测台头部 ✕ 同规格同语义：面板关掉，
               PaneLayout 由 v-show 保活，会话不掉线） -->
          <button class="mkt-close" v-tooltip="'关闭'" @click="emit('close')">
            <Icon name="close" :size="13" :stroke-width="1.4" />
          </button>
        </div>
      </div>
    </div>

    <nav class="market-sections" aria-label="市场类别">
      <button class="ftag" type="button" :class="{ active: section === 'apps' }" :aria-pressed="section === 'apps'" @click="section = 'apps'">Aide 应用</button>
      <button class="ftag" type="button" :class="{ active: section === 'plugins' }" :aria-pressed="section === 'plugins'" @click="section = 'plugins'">Agent 插件</button>
      <button class="ftag" type="button" :class="{ active: section === 'langpacks' }" :aria-pressed="section === 'langpacks'" @click="section = 'langpacks'">语言服务器</button>
    </nav>

    <div v-if="section === 'plugins'" ref="sourcesRef" class="sources" :class="{ highlight: highlightSources }">
      <span class="lbl">源</span>
      <div
        v-for="s in sources"
        :key="s.id"
        class="chip"
        :class="{ on: s.enabled }"
        @click="setSourceEnabled(s.id, !s.enabled)"
      >
        <span class="dot"></span>
        <span class="nm">{{ sourceLabel(s.id) }}</span>
        <span class="cnt">{{ countOf(s.id) }}</span>
        <span class="refr" v-tooltip="'刷新此源'" @click.stop="refreshSource(s.id)">⟳</span>
        <span class="switch" v-tooltip="'开/关'" @click.stop="setSourceEnabled(s.id, !s.enabled)"></span>
      </div>
    </div>

    <div class="content" :class="{ 'content-single': section !== 'plugins' || sideTags.length === 0 }">
    <div class="list">
      <div v-if="section === 'plugins'" class="filter-row">
        <span
          v-for="c in categories"
          :key="c.key"
          class="ftag"
          :class="{ active: activeCategory === c.key }"
          @click="activeCategory = c.key"
        >
          {{ c.label }}<span class="n">{{ c.count }}</span>
        </span>
      </div>

      <!-- 推荐视图：Hero + 精选推荐网格（仿设计稿首屏） -->
      <MarketplaceApps v-if="section === 'apps'" :key="workspaceRoot" :search="searchQuery" />
      <template v-else-if="section === 'plugins' && showFeaturedHome">
        <div class="hero">
          <div class="hero-text">
            <div class="hero-title">发现更多可能性</div>
            <div class="hero-sub">精选优质插件，扩展 Aide 的能力边界</div>
            <button class="hero-btn" @click="openPluginDevDocs">
              了解插件开发 <span class="arrow">→</span>
            </button>
          </div>
          <div class="hero-art" aria-hidden="true">
            <div class="hero-orb"></div>
            <div class="hero-cube"><Icon name="package" :size="40" /></div>
          </div>
        </div>

        <template v-if="suggestedPacks.length">
          <h3 class="sec-title">为当前项目装上语言服务器</h3>
          <div class="sec-hint">装好后即可跳转定义、查找引用、查看调用层级；AI 的代码导航也会用上它。</div>
          <LanguagePackCard v-for="p in suggestedPacks" :key="p.id" :pack="p" in-use />
        </template>

        <h3 class="sec-title">精选推荐</h3>
        <div class="featured-grid">
          <MarketplacePluginCard
            v-for="p in featuredPlugins"
            :key="p.name"
            :entry="p"
            variant="featured"
          />
        </div>
      </template>

      <template v-else-if="section === 'langpacks'">
        <div class="pack-intro">
          <div class="pack-intro-title">语言服务器</div>
          <div class="pack-intro-sub">
            一键安装到当前窗口连着的机器（本机、WSL、SSH 各装各的）。装好后即可跳转定义、查找引用、查看调用层级，AI 的代码导航也会用上它。
          </div>
        </div>
        <LanguagePackCard v-for="p in visiblePacks" :key="p.id" :pack="p" :in-use="packInUse(p.langs)" />
        <div v-if="visiblePacks.length === 0" class="empty">
          <div class="empty-icon"><Icon name="search" :size="32" /></div>
          <div class="empty-text">没有匹配的语言服务器</div>
        </div>
      </template>

      <template v-else>
      <div v-if="hiddenCount > 0" class="hidden-row" @click="showHidden = !showHidden">
        已隐藏 {{ hiddenCount }} 个 Aide 不可用的插件
        <span class="caret">{{ showHidden ? "▾" : "▸" }}</span>
      </div>

      <div v-if="showHidden && hiddenCount > 0" class="hidden-detail">
        组件清单在安装后由 SDK 自动发现
      </div>

      <!-- Loading: skeleton cards -->
      <div v-if="loading" class="plugin-list">
        <div v-for="i in 4" :key="i" class="skeleton-card">
          <div class="skel-body">
            <div class="skel-line skel-title"></div>
            <div class="skel-line skel-desc"></div>
            <div class="skel-line skel-tags"></div>
          </div>
          <div class="skel-btn"></div>
        </div>
      </div>

      <!-- Empty: installed view, none installed -->
      <div v-else-if="activeCategory === 'installed' && visiblePlugins.length === 0 && searchQuery.trim() === ''" class="empty">
        <div class="empty-icon"><Icon name="package" :size="32" /></div>
        <div class="empty-text">还没有安装任何插件</div>
        <div class="empty-hint">在上方选「全部」浏览市场，点「安装」即可</div>
      </div>

      <!-- Empty: no plugins loaded -->
      <div v-else-if="visiblePlugins.length === 0 && searchQuery.trim() === ''" class="empty">
        <div class="empty-icon"><Icon name="package" :size="32" /></div>
        <div class="empty-text">暂无可用的插件</div>
        <div class="empty-hint">检查市场源或稍后重试</div>
        <button class="empty-retry" @click="fetchPlugins">重新加载</button>
      </div>

      <!-- Empty: search no results -->
      <div v-else-if="visiblePlugins.length === 0" class="empty">
        <div class="empty-icon"><Icon name="search" :size="32" /></div>
        <div class="empty-text">没有匹配的插件</div>
        <div class="empty-hint">尝试调整搜索关键词</div>
      </div>

      <!-- Plugin list -->
      <div v-else class="plugin-list">
        <MarketplacePluginCard
          v-for="p in visiblePlugins"
          :key="p.name"
          :entry="p"
        />
      </div>
      </template>
    </div>

    <!-- 右侧栏：热门标签（真实分类计数，点击跳转） -->
    <aside v-if="section === 'plugins' && sideTags.length" class="side">
      <div class="side-card">
        <h4>热门标签</h4>
        <div
          v-for="t in sideTags"
          :key="t.key"
          class="side-tag"
          :class="{ active: activeCategory === t.key }"
          @click="activeCategory = t.key"
        >
          <span class="t">{{ t.label }}</span>
          <span class="n">{{ t.count }}</span>
        </div>
      </div>
    </aside>
    </div>

    <div v-if="section === 'plugins'" class="foot">
      <span class="pill">{{ installedPlugins.size }} 已安装</span><span class="sep">·</span>
      <span class="pill">{{ enabledCount }} 已启用</span><span class="sep">·</span>
      <span>启用变更在下一次消息往返生效</span>
    </div>
  </div>
</template>

<style scoped>
.marketplace-tab {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.market-sections {
  display: flex;
  gap: 6px;
  padding: 0 16px 8px;
}
.content.content-single {
  grid-template-columns: minmax(0, 1fr);
}

/* ── Error ── */

.error-banner {
  padding: 10px 12px;
  margin-bottom: 8px;
  border-radius: var(--aide-radius-md);
  background: color-mix(in srgb, var(--aide-danger) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--aide-danger) 30%, transparent);
}

.error-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.error-text {
  font-size: 12px;
  color: var(--aide-danger);
  white-space: pre-line;
  line-height: 1.5;
}

.error-actions {
  display: flex;
  gap: 8px;
}

.error-btn {
  background: none;
  border: 1px solid color-mix(in srgb, var(--aide-danger) 40%, transparent);
  color: var(--aide-danger);
  padding: 4px 12px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 11px;
  font-family: inherit;
  white-space: nowrap;
  transition: all 0.12s;
}

.error-btn:hover {
  background: color-mix(in srgb, var(--aide-danger) 20%, transparent);
}

.error-btn-primary {
  border-color: var(--aide-accent);
  color: var(--aide-accent);
}

.error-btn-primary:hover {
  background: color-mix(in srgb, var(--aide-info) 12%, transparent);
}

/* ── Main head ── */

.main-head {
  flex: 0 0 auto;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--aide-border);
}

.main-head .row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.head-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 关闭按钮：与 MemoryObservatory 的 .mo-close 同规格（26px / radius-sm /
   muted → hover 提亮），两个主区视图的关闭入口视觉一致 */
.mkt-close {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border: none;
  border-radius: var(--aide-radius-sm);
  background: transparent;
  color: var(--aide-text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.mkt-close:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.main-head h1 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

/* ── 内容区：主列 + 右侧栏（仿设计稿双栏） ── */

.content {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 220px;
}

/* ── Hero 横幅 ── */

.hero {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 12px;
  padding: 20px 24px;
  border-radius: var(--aide-radius-md);
  border: 1px solid var(--aide-border-subtle);
  background: linear-gradient(
    120deg,
    var(--aide-bg-raised) 0%,
    var(--aide-surface-default) 55%,
    var(--aide-accent-subtle) 130%
  );
  overflow: hidden;
  box-shadow: var(--aide-highlight-inset);
}

.hero-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--aide-text-primary);
}

.hero-sub {
  margin-top: 5px;
  font-size: 12px;
  color: var(--aide-text-secondary);
}

.hero-btn {
  margin-top: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: inherit;
  font-size: 12px;
  padding: 6px 14px;
  border-radius: var(--aide-radius-sm);
  cursor: pointer;
  border: 1px solid var(--aide-border);
  background: var(--aide-bg-raised);
  color: var(--aide-text-primary);
  transition: background 0.12s, border-color 0.12s;
}

.hero-btn:hover {
  background: var(--aide-surface-hover);
  border-color: var(--aide-accent);
  color: var(--aide-accent);
}

.hero-btn .arrow {
  font-size: 14px;
}

.hero-art {
  position: relative;
  flex: 0 0 auto;
  width: 72px;
  height: 72px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--aide-accent);
}

.hero-orb {
  position: absolute;
  inset: -30px;
  background: radial-gradient(
    circle,
    color-mix(in srgb, var(--aide-accent) 22%, transparent) 0%,
    transparent 65%
  );
  pointer-events: none;
}

.hero-cube {
  position: relative;
  width: 56px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 14px;
  background: var(--aide-accent-subtle);
  border: 1px solid color-mix(in srgb, var(--aide-accent) 35%, transparent);
  box-shadow: 0 6px 20px color-mix(in srgb, var(--aide-accent) 18%, transparent);
}

.sec-title {
  margin: 18px 0 4px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--aide-text-primary);
}

.sec-hint {
  font-size: 12px;
  color: var(--aide-text-secondary);
  line-height: 1.5;
}

/* 「语言服务器」分类头 */
.pack-intro {
  padding: 4px 0 2px;
}

.pack-intro-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--aide-text-primary);
}

.pack-intro-sub {
  margin-top: 4px;
  font-size: 12px;
  color: var(--aide-text-secondary);
  line-height: 1.55;
}

/* 精选推荐网格：自适应 2~3 列（仿设计稿卡片墙） */
.featured-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
  margin-top: 6px;
}

/* ── 右侧栏 ── */

.side {
  border-left: 1px solid var(--aide-border);
  padding: 16px 14px;
  overflow-y: auto;
}

.side-card h4 {
  margin: 0 0 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--aide-text-primary);
}

.side-tag {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  border-radius: var(--aide-radius-sm);
  font-size: 12px;
  color: var(--aide-text-secondary);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.side-tag:hover {
  background: var(--aide-surface-hover);
  color: var(--aide-text-primary);
}

.side-tag.active {
  color: var(--aide-accent);
  background: var(--aide-accent-subtle);
}

.side-tag .n {
  font-size: 11px;
  color: var(--aide-text-muted);
}

/* 窄面板（宽度 < 860px）隐藏右侧栏，主列占满 */
@media (max-width: 860px) {
  .content {
    grid-template-columns: minmax(0, 1fr);
  }
  .side {
    display: none;
  }
}

/* ── Search ── */

.search {
  position: relative;
  flex: 0 0 280px;
}

.search input {
  width: 100%;
  background: var(--aide-bg-raised);
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-primary);
  font-family: inherit;
  font-size: 12.5px;
  padding: 7px 10px 7px 30px;
  outline: none;
  box-sizing: border-box;
}

.search input:focus {
  border-color: color-mix(in srgb, var(--aide-accent) 45%, transparent);
  box-shadow: 0 0 0 3px var(--aide-accent-subtle);
}

.search input::placeholder {
  color: var(--aide-text-muted);
}

.search .ic {
  position: absolute;
  left: 9px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--aide-text-muted);
  font-size: 13px;
  pointer-events: none;
}

/* ── Sources bar ── */

.sources {
  padding: 14px 22px;
  border-bottom: 1px solid var(--aide-border);
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.sources.highlight {
  border-color: color-mix(in srgb, var(--aide-accent) 45%, transparent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--aide-accent) 25%, transparent);
  transition: border-color .2s, box-shadow .2s;
}

.sources .lbl {
  color: var(--aide-text-muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  margin-right: 2px;
}

.chip {
  display: flex;
  align-items: center;
  gap: 9px;
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  border-radius: 20px;
  padding: 6px 8px 6px 12px;
  transition: border-color 0.15s, background 0.15s;
  cursor: pointer;
}

.chip.on {
  border-color: color-mix(in srgb, var(--aide-accent) 45%, transparent);
  background: var(--aide-accent-subtle);
}

.chip .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--aide-text-muted);
  flex: 0 0 auto;
}

.chip.on .dot {
  background: var(--aide-success);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--aide-success) 18%, transparent);
}

.chip .nm {
  font-size: 12.5px;
  color: var(--aide-text-secondary);
  font-weight: 500;
}

.chip.on .nm {
  color: var(--aide-text-primary);
}

.chip .cnt {
  font-family: inherit;
  font-size: 11px;
  color: var(--aide-text-muted);
  background: var(--aide-bg-deep);
  padding: 1px 7px;
  border-radius: 10px;
}

.chip.on .cnt {
  color: var(--aide-accent);
}

.chip .refr {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  color: var(--aide-text-muted);
  cursor: pointer;
  border: 1px solid transparent;
  font-size: 14px;
}

.chip .refr:hover {
  color: var(--aide-accent);
  border-color: var(--aide-border);
}

.switch {
  width: 30px;
  height: 17px;
  border-radius: 10px;
  background: var(--aide-border);
  position: relative;
  cursor: pointer;
  flex: 0 0 auto;
  transition: background 0.15s;
}

.switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--aide-text-primary);
  transition: left 0.15s, background 0.15s;
}

.chip.on .switch {
  background: var(--aide-accent);
}

.chip.on .switch::after {
  left: 15px;
  background: var(--aide-text-on-accent);
}

/* ── Plugin list ── */

.list {
  min-height: 0;
  overflow-y: auto;
  padding: 8px 22px 22px;
}

.filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 0 6px;
  flex-wrap: wrap;
}

.ftag {
  font-size: 11.5px;
  color: var(--aide-text-secondary);
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  border-radius: 14px;
  padding: 3px 11px;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.ftag.active {
  color: var(--aide-accent);
  border-color: color-mix(in srgb, var(--aide-accent) 45%, transparent);
  background: var(--aide-accent-subtle);
}

.ftag .n {
  font-family: inherit;
  color: var(--aide-text-muted);
  margin-left: 5px;
}

.hidden-row {
  font-size: 11.5px;
  color: var(--aide-text-muted);
  cursor: pointer;
  padding: 6px 0;
  display: flex;
  align-items: center;
  gap: 6px;
}

.hidden-row .caret {
  font-size: 14px;
}

.hidden-detail {
  font-size: 11px;
  color: var(--aide-text-muted);
  padding: 4px 0 8px;
}

/* ── Skeleton ── */

.skeleton-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px;
  border-radius: 8px;
}

.skel-body {
  flex: 1;
}

.skel-line {
  height: 12px;
  border-radius: 4px;
  background: var(--aide-surface-hover);
  animation: pulse 1.5s ease-in-out infinite;
}

.skel-title {
  width: 60%;
  margin-bottom: 8px;
}

.skel-desc {
  width: 80%;
  margin-bottom: 8px;
  height: 10px;
}

.skel-tags {
  width: 40%;
  height: 10px;
}

.skel-btn {
  width: 60px;
  height: 26px;
  border-radius: var(--aide-radius-sm);
  background: var(--aide-surface-hover);
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 0.4;
  }
  50% {
    opacity: 0.7;
  }
}

/* ── Empty ── */

.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--aide-text-muted);
}

.empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--aide-accent);
  margin-bottom: 10px;
}

.empty-text {
  font-size: 13px;
  margin-bottom: 4px;
}

.empty-hint {
  font-size: 11px;
  color: var(--aide-text-muted);
  margin-bottom: 12px;
}

.empty-retry {
  background: var(--aide-accent);
  border: none;
  color: var(--aide-text-on-accent);
  padding: 6px 16px;
  border-radius: var(--aide-radius-sm);
  cursor: pointer;
  font-size: 12px;
  font-family: inherit;
}

.empty-retry:hover {
  filter: brightness(1.1);
}

/* ── Footer ── */

.foot {
  flex: 0 0 auto;
  border-top: 1px solid var(--aide-border);
  padding: 8px 22px;
  display: flex;
  align-items: center;
  gap: 14px;
  background: var(--aide-bg-deep);
  font-size: 11px;
  color: var(--aide-text-muted);
}

.foot .pill {
  font-family: inherit;
  color: var(--aide-text-secondary);
}

.foot .sep {
  color: var(--aide-border);
}

/* ── Scrollbar ── */

.list::-webkit-scrollbar {
  width: 4px;
}

.list::-webkit-scrollbar-track {
  background: transparent;
}

.list::-webkit-scrollbar-thumb {
  background: var(--aide-surface-hover);
  border-radius: 2px;
}
</style>
