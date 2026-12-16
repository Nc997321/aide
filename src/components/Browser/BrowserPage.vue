<script setup lang="ts">
/**
 * 页面中标签内容：一张页面中标签 ↔ 一个原生浏览器视图（spec 2026-12-16）。
 * 多页面不再共用一条内部标签条——每张中标签就是一张页面；工具栏 / 地址栏 / 收藏 /
 * 历史 / 开始页保留。原生视图几何与显隐按本标签自己的占位区同步（分屏时多个页面可同时可见）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import AInput from "@/ui/AInput.vue";
import type { AInputHandle } from "@/ui/input";
import { api } from "@aide/sdk";
import {
  useEmbeddedBrowser,
  type BoundsDto,
  type BrowserViewDto,
  type NavStateDto,
} from "../../composables/browser/useEmbeddedBrowser";
import { useBrowserViews, type BrowserViewSnapshot } from "../../composables/browser/useBrowserViews";
import { useBrowserBookmarks } from "../../composables/browser/useBrowserBookmarks";
import { usePaneLayout } from "../../composables/usePaneLayout";
import { overlayLayerOpen, chromeOverlayOpen } from "../../directives/overlayLayer";
import FilePickerDialog from "../FilePickerDialog.vue";
import Icon from "../Icon.vue";
import BookmarkActions from "./BookmarkActions.vue";
import BookmarkFolderMenu from "./BookmarkFolderMenu.vue";
import BrowserStartPage from "./BrowserPanel/BrowserStartPage.vue";
import BrowserMenu, { type BrowserMenuAction } from "./BrowserPanel/BrowserMenu.vue";
import BrowserLibraryDialog from "./BrowserPanel/BrowserLibraryDialog.vue";
import BrowserCreationDialog from "./BrowserPanel/BrowserCreationDialog.vue";
import { useBrowserHistory, type BrowserRecent, type CreationMode } from "../../composables/browser/useBrowserHistory";
import { useBrowserStartActions } from "../../composables/browser/useBrowserStartActions";
import {
  buildBookmarkBar,
  formatImportReport,
  normalizeBrowserUrl,
  tabLabelOf,
  urlOfNav,
  type BookmarkEntry,
  type BookmarkFolder,
} from "../../utils/browser";
import type { TabItem } from "../../composables/paneLayout/tree";

const props = defineProps<{ tab: TabItem; active: boolean }>();
const pl = usePaneLayout();
const browser = useEmbeddedBrowser();
const coordinator = useBrowserViews();
const { views } = coordinator;

interface PageState {
  id: string;
  viewId: string | null;
  url: string;
  nav: NavStateDto | null;
  canGoBack: boolean;
  canGoForward: boolean;
  label: string | null;
  origin: "user" | "agent";
}

const page = reactive<PageState>({
  id: props.tab.id,
  viewId: props.tab.viewId ?? null,
  url: props.tab.pageUrl ?? "",
  nav: null,
  canGoBack: false,
  canGoForward: false,
  label: null,
  origin: "user",
});

const addressEl = ref<AInputHandle | null>(null);
const address = ref(page.url);
const surfaceEl = ref<HTMLElement | null>(null);
const message = ref("");
const messageTone = ref<"info" | "error">("info");

let ro: ResizeObserver | null = null;
let rafId = 0;

const faultLoggedAt = new Map<string, number>();
function fault(op: string, e: unknown) {
  const line = `[browser] ${op} failed: ${typeof e === "string" ? e : String(e)}`;
  const now = Date.now();
  if (now - (faultLoggedAt.get(line) ?? 0) < 5000) return;
  faultLoggedAt.set(line, now);
  void api.logFrontendError(line).catch(() => {});
}

function errText(e: unknown): string {
  return typeof e === "string" ? e : String(e);
}
function setError(e: unknown) { messageTone.value = "error"; message.value = errText(e); }
function setInfo(text: string) { messageTone.value = "info"; message.value = text; }
function clearMessage() { message.value = ""; }

function rectOf(): BoundsDto | null {
  const el = surfaceEl.value;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

const viewAllowed = computed(() => props.active && !overlayLayerOpen.value && !chromeOverlayOpen.value);

function syncBounds() {
  const viewId = page.viewId;
  if (!viewId || !viewAllowed.value) return;
  const b = rectOf();
  if (!b) return;
  void browser.setBounds(viewId, b).catch((e) => fault(`set_bounds ${viewId}`, e));
}

function scheduleSync() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    syncBounds();
  });
}

async function showActive() {
  await nextTick();
  const viewId = page.viewId;
  if (!viewId || !viewAllowed.value) return;
  await browser.setDisplayed(viewId, true).catch((e) => fault(`set_displayed(true) ${viewId}`, e));
  await nextTick();
  syncBounds();
}

function hideView() {
  const viewId = page.viewId;
  if (!viewId) return;
  void browser.setDisplayed(viewId, false).catch((e) => fault(`set_displayed(false) ${viewId}`, e));
}

function syncAddressFromTab() {
  if (document.activeElement === addressEl.value?.element) return;
  address.value = page.url;
}

function applyDtoToPage(dto: BrowserViewDto) {
  page.viewId = dto.id;
  page.nav = dto.nav;
  page.canGoBack = dto.can_go_back;
  page.canGoForward = dto.can_go_forward;
  page.url = urlOfNav(dto.nav) || page.url;
  page.label = dto.label;
  page.origin = dto.origin;
  if (page.url) syncAddressFromTab();
  if (props.tab.viewId !== dto.id) pl.updateMediumTab(props.tab.id, { viewId: dto.id });
}

function applySnapshot(snap: BrowserViewSnapshot) {
  page.nav = snap.nav;
  page.canGoBack = snap.canGoBack;
  page.canGoForward = snap.canGoForward;
  page.label = snap.label;
  page.origin = snap.origin;
  const url = urlOfNav(snap.nav);
  if (url) {
    page.url = url;
    syncAddressFromTab();
  }
}

watch(
  () => (page.viewId ? views[page.viewId] : undefined),
  (snap) => {
    if (snap) applySnapshot(snap);
  },
  { immediate: true, deep: true },
);

// ── 首次导航建原生视图 ──
async function ensureView(url: string): Promise<boolean> {
  if (page.viewId) return true;
  await nextTick();
  const b = rectOf();
  if (!b) {
    setError("占位区未就绪（宽高为 0）");
    return false;
  }
  try {
    const dto = await coordinator.createViewForTab(props.tab.id, url, b);
    applyDtoToPage(dto);
    clearMessage();
    if (viewAllowed.value) await showActive();
    return true;
  } catch (e) {
    setError(e);
    return false;
  }
}

async function waitForSurface(): Promise<boolean> {
  for (let i = 0; i < 10; i += 1) {
    await nextTick();
    if (rectOf()) return true;
    await new Promise((r) => requestAnimationFrame(r));
  }
  return false;
}

async function go() {
  const target = address.value.trim() ? normalizeBrowserUrl(address.value) : "";
  if (!target) return;
  clearMessage();
  try {
    if (!page.viewId) {
      if (!(await ensureView(target))) return;
      page.url = target;
    } else {
      const dto = await browser.navigate(page.viewId, target);
      coordinator.applyViewSnapshot(dto);
      applyDtoToPage(dto);
    }
  } catch (e) {
    setError(e);
  }
}

async function reload() {
  if (!page.viewId) { await go(); return; }
  clearMessage();
  try {
    const dto = await browser.navigate(page.viewId, page.url);
    coordinator.applyViewSnapshot(dto);
    applyDtoToPage(dto);
  } catch (e) {
    setError(e);
  }
}

async function back() {
  if (!page.viewId) return;
  try {
    const dto = await browser.goBack(page.viewId);
    coordinator.applyViewSnapshot(dto);
    applyDtoToPage(dto);
  } catch (e) { setError(e); }
}

async function forward() {
  if (!page.viewId) return;
  try {
    const dto = await browser.goForward(page.viewId);
    coordinator.applyViewSnapshot(dto);
    applyDtoToPage(dto);
  } catch (e) { setError(e); }
}

// ── 书签 ──
const {
  bookmarks,
  favicons,
  refresh: refreshBookmarks,
  add: addBookmark,
  remove: removeBookmark,
  move: moveBookmark,
  importFromFile,
  idOf: bookmarkIdOf,
} = useBrowserBookmarks();

const bookmarkContext = ref<{ id: string; x: number; y: number } | null>(null);
const contextBookmark = computed(() => bookmarks.value.find(b => b.id === bookmarkContext.value?.id));
const draggedBookmark = ref<string | null>(null);
function bookmarkContextMenu(id: string, event: MouseEvent) {
  bookmarkContext.value = { id, x: event.clientX, y: event.clientY };
  openFolder.value = null;
}
function startBookmarkDrag(id: string, event: DragEvent) {
  draggedBookmark.value = id;
  event.dataTransfer?.setData("text/plain", id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}
async function relocateBookmark(id: string, folders: string[], before: string | null = null) {
  try { await moveBookmark(id, folders, before); openFolder.value = null; }
  catch (e) { setError(e); }
}
function dropBesideBookmark(id: string, event: DragEvent) {
  const target = bookmarks.value.find(b => b.id === id);
  if (!target) return;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const after = event.clientX > rect.left + rect.width / 2;
  const siblings = bookmarks.value.filter(b => JSON.stringify(b.folders) === JSON.stringify(target.folders) && b.id !== draggedBookmark.value);
  const next = siblings[siblings.findIndex(b => b.id === id) + 1];
  dropBookmark(target.folders, after ? next?.id ?? null : id);
}
function dropBookmark(folders: string[], before: string | null = null) {
  const id = draggedBookmark.value;
  draggedBookmark.value = null;
  if (id && id !== before) void relocateBookmark(id, folders, before);
}

const pickerVisible = ref(false);
const bookmarkBar = computed(() => buildBookmarkBar(bookmarks.value));
const openFolder = ref<BookmarkFolder | null>(null);
const folderMenuAnchor = ref({ left: 0, top: 0 });
function entryKey(e: BookmarkEntry): string {
  return e.kind === "folder" ? `f:${e.folder.path.join("/")}` : `b:${e.id}`;
}
function openFolderMenu(folder: BookmarkFolder, ev: MouseEvent) {
  const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
  folderMenuAnchor.value = { left: r.left, top: r.bottom + 2 };
  openFolder.value = folder;
}
async function onFolderPick(url: string) {
  openFolder.value = null;
  await nextTick();
  await openBookmark(url);
}

const starTarget = computed(() => page.url || (address.value.trim() ? normalizeBrowserUrl(address.value) : ""));
const starred = computed(() => !!starTarget.value && bookmarkIdOf(starTarget.value) !== null);

async function toggleBookmark() {
  const url = starTarget.value;
  if (!url) return;
  try {
    const existing = bookmarkIdOf(url);
    if (existing) {
      await removeBookmark(existing);
      setInfo("已取消收藏");
    } else {
      const saved = await addBookmark(tabLabelOf(url), url);
      setInfo(`已收藏：${saved.title}`);
    }
  } catch (e) { setError(e); }
}
async function removeFromBar(id: string) {
  try { await removeBookmark(id); } catch (e) { setError(e); }
}
async function openBookmark(url: string) {
  address.value = url;
  await go();
}
async function onImportFile(path: string) {
  try { setInfo(formatImportReport(await importFromFile(path))); }
  catch (e) { setError(e); }
}

// ── 开始页与菜单 ──
const history = useBrowserHistory();
const startActions = useBrowserStartActions();
const menuButton = ref<HTMLButtonElement | null>(null);
const menuAnchor = ref<{ right: number; top: number } | null>(null);
const library = ref<"bookmarks" | "history" | null>(null);
const creation = ref<CreationMode | null>(null);
const mediaPickerVisible = ref(false);

function toggleMenu(event: MouseEvent): void {
  if (menuAnchor.value) { closeMenu(); return; }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  menuAnchor.value = { right: rect.right, top: rect.bottom + 6 };
}
function closeMenu(): void {
  menuAnchor.value = null;
  menuButton.value?.focus();
}
function openNewPage() {
  pl.addMediumTab("page", { title: "新页面", wsKey: props.tab.wsKey, wsPath: props.tab.wsPath }, { ownerTabId: props.tab.id });
}
function onMenuAction(action: BrowserMenuAction): void {
  menuAnchor.value = null;
  if (action === "new-tab") openNewPage();
  else if (action === "import") pickerVisible.value = true;
  else library.value = action;
}
async function openLibraryUrl(url: string): Promise<void> {
  library.value = null;
  await nextTick();
  await openBookmark(url);
}
async function openRecent(entry: BrowserRecent): Promise<void> {
  library.value = null;
  await nextTick();
  try {
    if (entry.kind === "web") await openBookmark(entry.url);
    else await startActions.resume(entry);
  } catch (cause) { setError(cause); }
}
async function onMediaFile(path: string): Promise<void> {
  mediaPickerVisible.value = false;
  await nextTick();
  try { await startActions.openMedia(path); }
  catch (cause) { setError(cause); }
}
function onCreationPrepared(): void {
  creation.value = null;
  setInfo("已填入会话草稿，请在输入框确认后发送");
}

// ── 可见性总闸 + 定格画面 ──
const SNAPSHOT_WAIT_MS = 700;
const snapshotSrc = ref("");
let visibilitySeq = 0;

async function takeSnapshot(viewId: string): Promise<string> {
  const timeout = new Promise<string>((resolve) => setTimeout(() => resolve(""), SNAPSHOT_WAIT_MS));
  const shot = browser.snapshot(viewId).catch((e) => {
    fault(`snapshot ${viewId}`, e);
    return "";
  });
  const got = await Promise.race([shot, timeout]);
  return typeof got === "string" && got.startsWith("data:image/") ? got : "";
}

watch(viewAllowed, async (ok) => {
  const seq = ++visibilitySeq;
  if (ok) {
    await showActive();
    if (seq === visibilitySeq) snapshotSrc.value = "";
    return;
  }
  if (props.active && page.viewId) {
    const shot = await takeSnapshot(page.viewId);
    if (seq !== visibilitySeq) return;
    snapshotSrc.value = shot;
    await nextTick();
  } else {
    snapshotSrc.value = "";
  }
  hideView();
});

onMounted(async () => {
  ro = new ResizeObserver(scheduleSync);
  if (surfaceEl.value) ro.observe(surfaceEl.value);
  window.addEventListener("resize", scheduleSync);
  void refreshBookmarks();
  void history.initialize().catch(setError);

  // 已有视图（跨组分屏移动后重新挂载）：从协调器快照或后端清单恢复状态
  if (page.viewId) {
    await nextTick();
    if (viewAllowed.value) await showActive();
  } else if (props.tab.viewId) {
    page.viewId = props.tab.viewId;
    const snap = views[page.viewId];
    if (snap) applySnapshot(snap);
    else {
      try {
        const list = await browser.listViews();
        const hit = list.find((v) => v.id === page.viewId);
        if (hit) { coordinator.applyViewSnapshot(hit); applyDtoToPage(hit); }
      } catch (e) { fault("views_list", e); }
    }
  } else if (props.tab.pageUrl) {
    // 外部请求打开地址（资料库网页产物 / 本地 HTML 预览）：挂载后自动导航
    page.url = props.tab.pageUrl;
    address.value = page.url;
    if (await waitForSurface()) {
      clearMessage();
      try {
        if (await ensureView(page.url)) {
          if (viewAllowed.value) await showActive();
        }
      } catch (e) { setError(e); }
    }
  }
});

onBeforeUnmount(() => {
  if (ro) { ro.disconnect(); ro = null; }
  window.removeEventListener("resize", scheduleSync);
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  const viewId = page.viewId;
  if (!viewId) return;
  // 标签只是跨分屏组移动：原生视图留着，新组的 BrowserPage 挂载后接管显隐与几何。
  if (pl.hasTab(props.tab.id)) return;
  void browser.setDisplayed(viewId, false).catch((e) => fault(`set_displayed(false) ${viewId}`, e));
  // 标签已被关闭：销毁原生视图（视图关闭事件回到协调器，幂等）
  coordinator.forgetView(viewId);
  void browser.close(viewId).catch(() => {});
});
</script>

<template>
  <div v-show="props.active" class="browser-page">
    <div class="bp-toolbar">
      <button class="bp-btn" :disabled="!page.canGoBack" title="后退" @click="back">‹</button>
      <button class="bp-btn" :disabled="!page.canGoForward" title="前进" @click="forward">›</button>
      <button class="bp-btn" title="刷新当前页面" @click="reload">⟳</button>
      <span v-if="page.nav?.state === 'loading'" class="bp-spin" aria-hidden="true" />
      <AInput unstyled
        ref="addressEl"
        v-model="address"
        class="bp-address"
        placeholder="输入网址"
        aria-label="网址"
        spellcheck="false"
        @keydown.enter.prevent="go"
      />
      <button
        class="bp-btn bp-star"
        :class="{ on: starred }"
        :disabled="!starTarget"
        :title="starred ? '取消收藏' : '收藏当前页面'"
        @click="toggleBookmark"
      >
        {{ starred ? "★" : "☆" }}
      </button>
      <button ref="menuButton" class="bp-btn bp-more" type="button" aria-label="更多浏览器操作" aria-haspopup="menu" :aria-expanded="menuAnchor !== null" @click="toggleMenu"><Icon name="more" :size="17" /></button>
    </div>

    <BrowserMenu v-if="menuAnchor" :anchor="menuAnchor" @select="onMenuAction" @close="closeMenu" />
    <BrowserLibraryDialog v-if="library" :kind="library" @close="library = null" @open="openLibraryUrl" @recent="openRecent" />
    <BrowserCreationDialog v-if="creation" :mode="creation" @close="creation = null" @prepared="onCreationPrepared" />

    <div v-if="history.showBookmarkBar.value" class="bp-bookmarks">
      <div class="bp-bm-list" @dragover.prevent @drop.prevent.self="dropBookmark([])">
        <template v-for="e in bookmarkBar" :key="entryKey(e)">
          <button
            v-if="e.kind === 'folder'"
            class="bp-bm bp-bm-folder"
            :title="`文件夹：${e.folder.name}`"
            @click="openFolderMenu(e.folder, $event)"
            @dragover.prevent
            @drop.prevent.stop="dropBookmark(e.folder.path)"
          >
            <Icon name="folder" :size="13" class="bp-bm-glyph" />
            <span class="bp-bm-label">{{ e.folder.name }}</span>
          </button>
          <div v-else class="bp-bm" :title="e.url" draggable="true"
            @dragstart="startBookmarkDrag(e.id, $event)" @dragend="draggedBookmark = null"
            @dragover.prevent @drop.prevent.stop="dropBesideBookmark(e.id, $event)"
            @contextmenu.prevent="bookmarkContextMenu(e.id, $event)">
            <img draggable="false" v-if="favicons[e.url]" class="bp-bm-icon" :src="favicons[e.url]" alt="" />
            <Icon v-else name="globe" :size="13" class="bp-bm-glyph" />
            <span class="bp-bm-label" @click="openBookmark(e.url)">{{ e.title }}</span>
            <button class="bp-bm-x" title="删除收藏" @click="removeFromBar(e.id)">✕</button>
          </div>
        </template>
      </div>
      <button class="bp-bm-import" @click="pickerVisible = true">导入…</button>
    </div>

    <BookmarkFolderMenu
      v-if="openFolder"
      :folder="openFolder"
      :anchor="folderMenuAnchor"
      :favicons="favicons"
      @context="bookmarkContextMenu"
      @drag="startBookmarkDrag"
      @drag-end="draggedBookmark = null"
      @drop-bookmark="dropBookmark"
      @open="onFolderPick"
      @close="openFolder = null"
    />

    <BookmarkActions v-if="bookmarkContext && contextBookmark" :bookmark="contextBookmark" :bookmarks="bookmarks"
      :x="bookmarkContext.x" :y="bookmarkContext.y" @close="bookmarkContext = null"
      @open="onFolderPick" @remove="removeFromBar" @move="relocateBookmark" />

    <div v-if="message" class="bp-notice" :class="{ err: messageTone === 'error' }">{{ message }}</div>

    <div ref="surfaceEl" class="bp-surface">
      <img v-if="snapshotSrc" class="bp-snapshot" :src="snapshotSrc" alt="" draggable="false" />
      <div v-if="!page.viewId" class="bp-start-scroll">
        <BrowserStartPage @create="creation = $event" @media="mediaPickerVisible = true" @history="library = 'history'" @open="openRecent" />
      </div>
    </div>

    <FilePickerDialog
      v-model:visible="pickerVisible"
      title="导入书签文件"
      empty-error="请选择书签文件（HTML 或 JSON）"
      @confirm="onImportFile"
    />
    <FilePickerDialog v-model:visible="mediaPickerVisible" title="打开视频或音频" empty-error="请选择视频或音频文件" @confirm="onMediaFile" />
  </div>
</template>

<style scoped>
.browser-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--aide-bg-base);
}

.bp-spin {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border: 1.5px solid var(--aide-text-muted);
  border-top-color: var(--aide-accent);
  border-radius: 50%;
  animation: bp-spin 0.8s linear infinite;
}
@keyframes bp-spin { to { transform: rotate(360deg); } }

.bp-toolbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  background: var(--aide-bg-deep);
  border-bottom: 1px solid var(--aide-border);
}

.bp-btn {
  flex: 0 0 auto;
  min-width: 30px;
  height: 28px;
  padding: 0 8px;
  font-size: 15px;
  line-height: 1;
  color: var(--aide-text-secondary);
  background: var(--aide-surface-default);
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm);
  cursor: pointer;
  transition: background var(--aide-ease-t), color var(--aide-ease-t);
}
.bp-btn:hover:not(:disabled) { background: var(--aide-surface-hover); color: var(--aide-text-primary); }
.bp-btn:disabled { opacity: 0.4; cursor: default; }

.bp-address {
  flex: 1 1 auto;
  min-width: 0;
  height: 28px;
  padding: 0 10px;
  font-size: 13px;
  font-family: var(--aide-font-mono);
  color: var(--aide-text-primary);
  background: var(--aide-bg-base);
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-sm);
  outline: none;
}
.bp-address:focus { border-color: var(--aide-focus-border); }
.bp-address:placeholder-shown { text-align: center; font-family: inherit; }
.bp-more { display: grid; place-items: center; padding-inline: var(--aide-space-unit); }
.bp-more:focus-visible { outline: 2px solid var(--aide-text-secondary); outline-offset: 2px; }
.bp-star { font-size: 14px; }
.bp-star.on:not(:disabled) { color: var(--aide-accent); border-color: var(--aide-accent); }

.bp-bookmarks {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  background: var(--aide-bg-deep);
  border-bottom: 1px solid var(--aide-border);
}
.bp-bm-list { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 4px; overflow-x: auto; }
.bp-bm { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; max-width: 180px; height: 24px; padding: 0 2px 0 8px; border-radius: var(--aide-radius-sm); transition: background var(--aide-ease-t); }
.bp-bm-folder { padding: 0 8px; border: none; background: none; cursor: pointer; }
.bp-bm-icon { flex: 0 0 auto; width: 14px; height: 14px; border-radius: 2px; object-fit: contain; }
.bp-bm-glyph { flex: 0 0 auto; color: var(--aide-text-muted); }
.bp-bm:hover { background: var(--aide-surface-hover); }
.bp-bm-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--aide-text-secondary); cursor: pointer; }
.bp-bm:hover .bp-bm-label { color: var(--aide-text-primary); }
.bp-bm-x { flex: 0 0 auto; width: 16px; height: 16px; padding: 0; font-size: 9px; line-height: 1; color: var(--aide-text-muted); background: transparent; border: none; border-radius: var(--aide-radius-sm); cursor: pointer; }
.bp-bm-x:hover { color: var(--aide-text-primary); background: var(--aide-surface-hover); }
.bp-bm-import { flex: 0 0 auto; height: 24px; padding: 0 8px; font-size: 12px; color: var(--aide-text-secondary); background: var(--aide-surface-default); border: 1px solid var(--aide-border); border-radius: var(--aide-radius-sm); cursor: pointer; transition: background var(--aide-ease-t), color var(--aide-ease-t); }
.bp-bm-import:hover { color: var(--aide-text-primary); background: var(--aide-surface-hover); }

.bp-notice { flex: 0 0 auto; padding: 4px 10px; font-size: 12px; color: var(--aide-text-secondary); background: var(--aide-surface-default); border-bottom: 1px solid var(--aide-border); }
.bp-notice.err { color: var(--aide-danger); }

.bp-surface {
  flex: 1 1 auto;
  position: relative;
  min-height: 0;
  background: var(--aide-surface-default);
  container: browser-surface / inline-size;
}
.bp-start-scroll { position: absolute; inset: 0; overflow-y: auto; }
.bp-snapshot { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; pointer-events: none; user-select: none; }
</style>
