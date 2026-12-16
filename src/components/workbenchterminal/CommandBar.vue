<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import AInput from "../../ui/AInput.vue";
import { useWorkbenchTerminal, type TerminalTask } from "../../composables/useWorkbenchTerminal";

const props = defineProps<{ task: TerminalTask }>();
const wb = useWorkbenchTerminal();
const editing = ref(false);
const draft = ref("");
const inputRef = ref<{ focus: () => void; select: () => void }>();

watch(() => props.task.phase, (phase) => {
  if (phase !== "review") editing.value = false;
});

function startEdit() {
  if (props.task.phase !== "review") return;
  draft.value = props.task.command ?? "";
  editing.value = true;
  nextTick(() => {
    inputRef.value?.focus();
    inputRef.value?.select();
  });
}

function cancelEdit() {
  editing.value = false;
}

function approve() {
  if (props.task.phase !== "review") return;
  const value = (editing.value ? draft.value : props.task.command ?? "").trim();
  if (!value) return;
  editing.value = false;
  void wb.approveTask(value, props.task.sessionId);
}

function reject() {
  wb.rejectTask(props.task.sessionId);
}

function dismiss() {
  wb.dismissTask(props.task.sessionId);
}

function stop() {
  wb.stopTask(props.task.sessionId);
}
</script>

<template>
  <section
    v-if="task.phase === 'review'"
    class="terminal-task-card"
    aria-label="AI 建议命令"
    @mousedown.stop
    @click.stop
    @keydown.stop
  >
    <div class="terminal-task-label">AI 建议</div>
    <div v-if="task.lastResult" class="terminal-task-context">
      <span
        class="terminal-task-context-status"
        :class="task.lastResult.exitCode === 0 ? 'is-ok' : 'is-failed'"
      >{{ task.lastResult.exitCode === 0 ? "上一条已完成" : `上一条失败 · 退出码 ${task.lastResult.exitCode}` }}</span>
      <span
        v-if="task.lastResult.outputTail"
        class="terminal-task-context-text"
        :title="task.lastResult.outputTail"
      > · {{ task.lastResult.outputTail }}</span>
    </div>
    <div class="terminal-task-line">
      <span class="terminal-task-prompt">$</span>
      <code v-if="!editing" class="terminal-task-command">{{ task.command }}</code>
      <AInput
        v-else
        ref="inputRef"
        v-model="draft"
        unstyled
        class="terminal-task-input"
        maxlength="8192"
        spellcheck="false"
        aria-label="修改命令"
        @keydown.enter.prevent="approve"
        @keydown.esc.prevent="cancelEdit"
        @keydown.stop
      />
    </div>
    <div class="terminal-task-actions">
      <template v-if="editing">
        <button class="terminal-task-btn is-primary" type="button" :disabled="!draft.trim()" @click="approve">允许</button>
        <button class="terminal-task-btn" type="button" @click="cancelEdit">取消</button>
      </template>
      <template v-else>
        <button class="terminal-task-btn is-primary" type="button" @click="approve">允许</button>
        <button class="terminal-task-btn" type="button" @click="startEdit">修改</button>
        <button class="terminal-task-btn" type="button" @click="reject">拒绝</button>
      </template>
    </div>
  </section>

  <div v-else-if="task.phase === 'generating'" class="terminal-task-chip" role="status">
    <span class="terminal-task-dot"></span>
    {{ task.generatingNext ? "正在根据输出生成下一条命令…" : "正在生成命令…" }}
  </div>

  <div
    v-else-if="task.phase === 'waiting'"
    class="terminal-task-waiting"
    role="status"
    title="命令在等你输入（比如 sudo 密码），输入完成后会自动继续"
  >
    <span class="terminal-task-dot is-waiting"></span>
    <span>等待你的输入</span>
    <button class="terminal-task-btn" type="button" @click="stop">停止</button>
  </div>

  <div v-else-if="task.phase === 'done'" class="terminal-task-done" role="status">
    <span class="terminal-task-check">✓</span>
    <span class="terminal-task-done-text" :title="task.message">{{ task.message }}</span>
    <button class="terminal-task-close" type="button" aria-label="关闭" @click="dismiss">×</button>
  </div>

  <section v-else-if="task.phase === 'needs_details'" class="terminal-task-message" role="alert">
    <button class="terminal-task-close" type="button" aria-label="关闭" @click="dismiss">×</button>
    <div class="terminal-task-label">AI 需要你补充信息</div>
    <div class="terminal-task-message-text">{{ task.message }}</div>
  </section>
</template>

<style scoped>
.terminal-task-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: 55vh;
  padding: var(--aide-space-unit) calc(2 * var(--aide-space-unit));
  background: var(--aide-bg-raised);
  border: 1px solid var(--aide-border-strong, var(--aide-border));
  border-radius: var(--aide-radius-md);
  box-shadow: var(--aide-shadow-md);
  color: var(--aide-text-primary);
  font: 12px/1.45 var(--aide-font-sans, sans-serif);
}

.terminal-task-label {
  margin-bottom: var(--aide-space-unit);
  color: var(--aide-accent);
  font-size: 11px;
}

.terminal-task-context {
  display: flex;
  align-items: baseline;
  min-width: 0;
  margin-bottom: var(--aide-space-unit);
  color: var(--aide-text-muted);
  font-size: 11px;
  line-height: 1.45;
}
.terminal-task-context-status { flex: none; }
.terminal-task-context-status.is-ok { color: var(--aide-success); }
.terminal-task-context-status.is-failed { color: var(--aide-danger); }
.terminal-task-context-text {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.terminal-task-line {
  display: flex;
  align-items: baseline;
  min-height: 0;
  overflow-y: auto;
  font: 12.5px/1.55 ui-monospace, "Cascadia Code", Consolas, monospace;
  scrollbar-width: thin;
}
.terminal-task-prompt {
  flex: none;
  margin-right: 6px;
  color: var(--aide-text-muted);
}
.terminal-task-command {
  min-width: 0;
  color: var(--aide-text-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: text;
}

.terminal-task-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  background: var(--aide-bg-deep);
  border: 1px solid var(--aide-border-strong, var(--aide-border));
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-primary);
  font: 12.5px ui-monospace, "Cascadia Code", Consolas, monospace;
  outline: none;
}
.terminal-task-input:focus {
  border-color: var(--aide-accent);
}

.terminal-task-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--aide-space-unit);
  margin-top: calc(1.5 * var(--aide-space-unit));
}

.terminal-task-btn {
  height: 24px;
  padding: 0 10px;
  background: transparent;
  border: 1px solid var(--aide-border-strong, var(--aide-border));
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-primary);
  font: 12px var(--aide-font-sans, sans-serif);
  cursor: pointer;
}
.terminal-task-btn:hover { background: var(--aide-surface-default); }
.terminal-task-btn:disabled { opacity: .5; cursor: default; }
.terminal-task-btn.is-primary {
  background: var(--aide-control-selected-bg);
  color: var(--aide-control-selected-text);
}

.terminal-task-chip,
.terminal-task-waiting,
.terminal-task-done {
  align-self: flex-end;
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: min(640px, 70%);
  margin-bottom: 24px;
  padding: 4px 10px;
  background: var(--aide-bg-raised);
  border: 1px solid var(--aide-border);
  border-radius: 999px;
  box-shadow: var(--aide-shadow-sm);
  color: var(--aide-text-secondary);
  font: 11.5px/1.5 var(--aide-font-sans, sans-serif);
}

.terminal-task-waiting { color: var(--aide-info); }

.terminal-task-dot {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--aide-text-muted);
  animation: terminal-task-pulse 1s infinite ease-in-out;
}
.terminal-task-dot.is-waiting { background: var(--aide-info); }

@keyframes terminal-task-pulse {
  0%, 100% { opacity: .25; }
  50% { opacity: 1; }
}

.terminal-task-check {
  flex: none;
  color: var(--aide-success);
}
.terminal-task-done-text {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--aide-text-primary);
}

.terminal-task-close {
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: var(--aide-radius-sm);
  color: var(--aide-text-muted);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.terminal-task-close:hover { background: var(--aide-surface-default); color: var(--aide-text-primary); }

.terminal-task-message {
  position: relative;
  margin-bottom: 24px;
  padding: calc(1.5 * var(--aide-space-unit)) calc(2.5 * var(--aide-space-unit)) calc(1.5 * var(--aide-space-unit)) calc(2 * var(--aide-space-unit));
  background: var(--aide-bg-raised);
  border: 1px solid var(--aide-border);
  border-radius: var(--aide-radius-md);
  box-shadow: var(--aide-shadow-md);
  color: var(--aide-text-primary);
  font: 12px/1.6 var(--aide-font-sans, sans-serif);
}
.terminal-task-message .terminal-task-close {
  position: absolute;
  top: 6px;
  right: 6px;
}
.terminal-task-message-text {
  max-height: 30vh;
  padding-right: 18px;
  overflow-y: auto;
  color: var(--aide-text-secondary);
  white-space: pre-wrap;
}

@media (prefers-reduced-motion: reduce) {
  .terminal-task-dot { animation: none; }
}
</style>
