// 项目任务（内置 Aide 应用，dialog 形态）。
// 配置读写与识别走 aide.tasks（Host 桥）；运行 / 停止复用 Aide 的运行配置与终端中标签。
// 所有文本只进 textContent：命令、路径、日志都来自工程，不能当 HTML。
(() => {
  const $ = (id) => document.getElementById(id);
  const errText = (e) => (e && e.message ? e.message : String(e));

  let configs = [];
  let selectedId = "";
  let draft = null;
  let envText = "";
  let requiredText = "";
  let states = {};
  let jdk = { home: "", label: "" };
  let workspaceRoot = "";
  let error = "";
  let detecting = false;
  let detectJobId = null;
  let detectProgress = "";
  let applying = false;
  let executing = false;
  let detectedTargets = null;
  let detectionWarning = "";
  let selectedTargetIds = new Set();
  let pendingDirectories = [];
  let scanLimited = false;
  let syncedDraft = null;

  // ── 小工具 ────────────────────────────────────────────────────────────────
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function genId() {
    return `rc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalize(cfg) {
    return {
      ...cfg,
      name: cfg.name ?? "",
      cwd: cfg.cwd ?? "",
      command: cfg.command ?? "",
      packageCommand: cfg.packageCommand ?? "",
      cleanCommand: cfg.cleanCommand ?? "",
      envFile: cfg.envFile ?? "",
      requiredEnv: cfg.requiredEnv ?? [],
    };
  }

  function taskDirectoryKey(path) {
    const normalized = String(path || "").replaceAll("\\", "/")
      .replace(/^\/\/\?\/UNC\//i, "//")
      .replace(/^\/\/\?\//, "")
      .replace(/\/+$/, "");
    return /^[a-z]:\//i.test(normalized) || (String(path).includes("\\") && normalized.startsWith("//"))
      ? normalized.toLowerCase()
      : normalized;
  }

  function formatEnv(config) {
    return Object.entries(config.env ?? {}).map(([k, v]) => `${k}=${v}`).join("\n");
  }

  function selected() {
    return configs.find((c) => c.id === selectedId) ?? null;
  }

  function isDirty() {
    const sel = selected();
    if (!sel || !draft) return false;
    const s = normalize(sel);
    return draft.name !== s.name
      || draft.cwd !== s.cwd
      || draft.command !== s.command
      || draft.packageCommand !== s.packageCommand
      || draft.cleanCommand !== s.cleanCommand
      || draft.envFile !== s.envFile
      || envText !== formatEnv(s)
      || requiredText !== (s.requiredEnv ?? []).join(", ");
  }

  function existingFor(target) {
    return configs.find((c) => taskDirectoryKey(c.cwd) === taskDirectoryKey(target.cwd));
  }

  function actionable(target) {
    return Boolean(target.command || target.packageCommand || target.cleanCommand);
  }

  function changed(target) {
    const existing = existingFor(target);
    return !existing || Boolean(
      (target.command && target.command !== existing.command)
      || (target.packageCommand && target.packageCommand !== existing.packageCommand)
      || (target.cleanCommand && target.cleanCommand !== existing.cleanCommand)
      || (target.sources?.length && JSON.stringify(target.requiredEnv ?? []) !== JSON.stringify(existing.requiredEnv ?? [])),
    );
  }

  // ── 草稿 ──────────────────────────────────────────────────────────────────
  function resetDraft() {
    const sel = selected();
    draft = sel ? normalize(sel) : null;
    envText = draft ? formatEnv(draft) : "";
    requiredText = draft ? (draft.requiredEnv ?? []).join(", ") : "";
    syncedDraft = null;
  }

  function syncInputs() {
    if (draft === syncedDraft) return;
    syncedDraft = draft;
    if (!draft) return;
    $("f-name").value = draft.name;
    $("f-cwd").value = draft.cwd;
    $("f-command").value = draft.command;
    $("f-package").value = draft.packageCommand;
    $("f-clean").value = draft.cleanCommand;
    $("f-envfile").value = draft.envFile;
    $("f-required").value = requiredText;
    $("f-env").value = envText;
  }

  // ── 渲染 ──────────────────────────────────────────────────────────────────
  function renderList() {
    const box = $("config-list");
    box.replaceChildren();
    if (!configs.length) {
      box.append(el("div", "rcd-list-empty", "暂无配置"));
    }
    for (const cfg of configs) {
      const item = el("button", `rcd-list-item${cfg.id === selectedId ? " active" : ""}`, cfg.name);
      item.type = "button";
      item.title = cfg.name;
      item.onclick = () => selectConfig(cfg.id);
      box.append(item);
    }
    $("btn-del").disabled = !selected();
  }

  function updateButtons() {
    const id = selectedId;
    const running = Boolean(id) && states[id] === "running";
    const packageRunning = Boolean(id) && states[`${id}__package`] === "running";
    const cleanRunning = Boolean(id) && states[`${id}__clean`] === "running";
    const hasDraft = Boolean(draft);
    if (hasDraft) {
      $("form-title").textContent = draft.name || "(未命名)";
      $("running-hint").hidden = !running;
      $("btn-run").textContent = running ? "重启" : "运行";
      $("btn-run").disabled = executing || !draft.command.trim();
      $("btn-stop").hidden = !running;
      $("btn-stop").disabled = executing;
      $("btn-package").hidden = !draft.packageCommand;
      $("btn-package").disabled = executing || packageRunning || cleanRunning;
      $("btn-package").textContent = packageRunning ? "打包中…" : "打包";
      $("btn-clean").hidden = !draft.cleanCommand;
      $("btn-clean").disabled = executing || packageRunning || cleanRunning;
      $("btn-clean").textContent = cleanRunning ? "清理中…" : "清理";
      $("btn-save").disabled = !isDirty() || executing;
    }
    const formError = $("form-error");
    formError.hidden = !error || Boolean(detectedTargets) || !hasDraft;
    formError.textContent = error;
    const empty = $("form-empty");
    empty.hidden = hasDraft;
    empty.textContent = emptyText();
    empty.classList.toggle("rcd-error", Boolean(error) && !detectedTargets);
  }

  function emptyText() {
    if (error && !detectedTargets) return error;
    if (detecting && !detectedTargets) {
      return detectProgress ? `正在识别项目任务…（${detectProgress}）` : "正在识别项目任务…";
    }
    return "识别项目任务，或点击 ＋ 新建";
  }

  function renderForm() {
    const hasDraft = Boolean(draft);
    $("form").hidden = !hasDraft;
    $("form-empty").hidden = hasDraft;
    if (hasDraft) syncInputs();
    updateButtons();
  }

  function renderJdk() {
    const val = $("jdk-val");
    const hint = $("jdk-hint");
    if (jdk.home) {
      val.textContent = jdk.label || jdk.home;
      val.classList.remove("shared");
      hint.textContent = "所有模块共享 · 启动时注入 JAVA_HOME";
    } else {
      val.textContent = "(系统默认) — 使用 PATH 中的 java";
      val.classList.add("shared");
      hint.textContent = "未选择工作区 JDK，使用 PATH 中的 java";
    }
  }

  function renderDetectButton() {
    const btn = $("btn-detect");
    if (detecting) {
      // 识别中：按钮变成「取消识别」（进行中的作业同时也会出现在标题栏的活动清单里、可在那边取消）
      btn.disabled = false;
      btn.title = "点击取消识别";
      $("detect-label").textContent = detectProgress ? `取消识别 · ${detectProgress}` : "取消识别";
    } else {
      btn.disabled = false;
      btn.title = "";
      $("detect-label").textContent = "识别项目任务";
    }
  }

  /** 识别进度 / 取消控件的小范围更新（不整页重绘，输入框不丢焦点）。 */
  function renderProgress() {
    renderDetectButton();
    const empty = $("form-empty");
    if (!draft) empty.textContent = emptyText();
    const progress = $("detect-progress");
    progress.hidden = !(detecting && detectedTargets);
    progress.textContent = detectProgress;
    $("detect-cancel").hidden = !detecting;
    $("detect-cancel").disabled = applying;
  }

  function detectItem(target) {
    const existing = existingFor(target);
    const label = el("label", "rcd-detect-item");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = selectedTargetIds.has(target.cwd);
    box.disabled = !actionable(target) || !changed(target) || applying;
    box.onchange = () => toggleTarget(target.cwd);
    const col = el("span", "rcd-detect-col");
    const verdict = !actionable(target) ? "启动方式待确认" : !existing ? "新增" : changed(target) ? "有更新" : "无变化";
    col.append(el("span", "rcd-detect-name", `${target.name} · ${verdict}`));
    col.append(el("span", "rcd-hint", target.cwd));
    if (target.command) col.append(el("span", "rcd-detect-cmd", `运行 · ${target.command}`));
    if (existing?.command && target.command && existing.command !== target.command) {
      col.append(el("span", "rcd-hint", `现有运行命令 · ${existing.command}`));
    }
    if (target.packageCommand) col.append(el("span", "rcd-detect-cmd", `打包 · ${target.packageCommand}`));
    if (existing?.packageCommand && target.packageCommand && existing.packageCommand !== target.packageCommand) {
      col.append(el("span", "rcd-hint", `现有打包命令 · ${existing.packageCommand}`));
    }
    if (target.cleanCommand) col.append(el("span", "rcd-detect-cmd", `清理 · ${target.cleanCommand}`));
    if (existing?.cleanCommand && target.cleanCommand && existing.cleanCommand !== target.cleanCommand) {
      col.append(el("span", "rcd-hint", `现有清理命令 · ${existing.cleanCommand}`));
    }
    if (target.requiredEnv?.length) {
      col.append(el("span", "rcd-hint", `必填变量 · ${target.requiredEnv.join("、")}`));
    }
    if (existing && target.sources?.length
      && JSON.stringify(target.requiredEnv ?? []) !== JSON.stringify(existing.requiredEnv ?? [])) {
      col.append(el("span", "rcd-hint", `现有必填变量 · ${(existing.requiredEnv ?? []).join("、") || "无"} → ${(target.requiredEnv ?? []).join("、") || "无"}`));
    }
    if (target.sources?.length) col.append(el("span", "rcd-hint", `依据 · ${target.sources.join("、")}`));
    label.append(box, col);
    return label;
  }

  function renderDetect() {
    const overlay = $("detect-overlay");
    overlay.hidden = !detectedTargets;
    if (!detectedTargets) return;

    const warning = $("detect-warning");
    warning.hidden = !detectionWarning;
    warning.textContent = detectionWarning;

    const pendingWrap = $("detect-pending-wrap");
    const pendingBox = $("detect-pending");
    pendingBox.replaceChildren();
    pendingWrap.hidden = pendingDirectories.length === 0;
    if (pendingDirectories.length) {
      $("detect-pending-summary").textContent = `可补扫的目录（${pendingDirectories.length}）`;
      for (const path of pendingDirectories) {
        const btn = el("button", "rcd-btn-ghost", `补扫 ${path}`);
        btn.type = "button";
        btn.disabled = detecting || applying;
        btn.onclick = () => void runDetect(path);
        pendingBox.append(btn);
      }
    }

    const scanForm = $("detect-scan-form");
    scanForm.hidden = !scanLimited;
    $("detect-scan-btn").disabled = detecting || applying;
    $("detect-scan-btn").textContent = detecting ? "识别中…" : "继续识别子目录";

    const detectError = $("detect-error");
    detectError.hidden = !error;
    detectError.textContent = error;

    $("detect-empty").hidden = detectedTargets.length > 0;
    const list = $("detect-list");
    list.replaceChildren();
    for (const target of detectedTargets) list.append(detectItem(target));

    $("detect-close").disabled = detecting || applying;
    $("detect-confirm").disabled = detecting || applying || !selectedTargetIds.size;
    $("detect-cancel").hidden = !detecting;
    $("detect-cancel").disabled = applying;
    const progress = $("detect-progress");
    progress.hidden = !detecting;
    progress.textContent = detectProgress;
  }

  function render() {
    renderList();
    renderForm();
    renderDetect();
    renderJdk();
    renderDetectButton();
  }

  // ── 动作 ──────────────────────────────────────────────────────────────────
  function selectConfig(id) {
    selectedId = id;
    error = "";
    resetDraft();
    render();
  }

  function toggleTarget(cwd) {
    if (selectedTargetIds.has(cwd)) selectedTargetIds.delete(cwd);
    else selectedTargetIds.add(cwd);
    selectedTargetIds = new Set(selectedTargetIds);
    renderDetect();
  }

  async function save() {
    if (!selected()) return true;
    const env = {};
    const keyPattern = /^[A-Za-z_][A-Za-z_0-9]*$/;
    const requiredEnv = [...new Set(requiredText.split(/[\s,，]+/).filter(Boolean))];
    for (const line of envText.split("\n")) {
      if (!line.trim()) continue;
      const sep = line.indexOf("=");
      const key = line.slice(0, sep).trim();
      if (sep < 1 || !keyPattern.test(key) || key.toUpperCase() === "JAVA_HOME") {
        error = "环境变量请逐行使用 KEY=VALUE。JAVA_HOME 由工作区 JDK 管理。";
        render();
        return false;
      }
      env[key] = line.slice(sep + 1);
    }
    if (requiredEnv.some((k) => !keyPattern.test(k))) {
      error = "必填变量名称无效";
      render();
      return false;
    }
    const updated = { ...draft, env, requiredEnv };
    try {
      const next = configs.map((c) => (c.id === updated.id ? updated : c));
      await aide.tasks.save(next);
      configs = next;
      error = "";
      resetDraft();
      render();
      return true;
    } catch (e) {
      error = errText(e);
      render();
      return false;
    }
  }

  async function execute(action) {
    const id = selectedId;
    if (!id || executing) return;
    executing = true;
    error = "";
    render();
    try {
      if (action !== "stop" && isDirty() && !(await save())) return;
      const cfg = configs.find((c) => c.id === id);
      if (!cfg) return;
      if (action === "stop") {
        await aide.tasks.stop(id);
        states = await aide.tasks.state().catch(() => states);
      } else if (action === "run") {
        await aide.tasks.run({ id, action: "run", restart: states[id] === "running" });
      } else {
        await aide.tasks.run({ id, action });
      }
      if (action !== "stop") {
        await aide.ui.close();
        return;
      }
    } catch (e) {
      error = errText(e);
    } finally {
      executing = false;
      render();
    }
  }

  async function addNew() {
    try {
      if (isDirty() && !(await save())) return;
      const cfg = normalize({ id: genId(), name: "新配置", cwd: workspaceRoot, command: "" });
      const next = [...configs, cfg];
      await aide.tasks.save(next);
      configs = next;
      selectedId = cfg.id;
      error = "";
      resetDraft();
    } catch (e) {
      error = errText(e);
    }
    render();
  }

  async function deleteSelected() {
    const sel = selected();
    if (!sel) return;
    try {
      const next = configs.filter((c) => c.id !== sel.id);
      await aide.tasks.save(next);
      configs = next;
      if (selectedId === sel.id) selectedId = configs[0]?.id ?? "";
      error = "";
      resetDraft();
    } catch (e) {
      error = errText(e);
    }
    render();
  }

  // ── 识别（Host 作业：立即返回 jobId，进度与终态走 job:<id> 事件）────────────────
  function applyDiscovery(result, subdirectory) {
    const candidates = result.candidates ?? [];
    if (subdirectory) {
      const combined = new Map((detectedTargets ?? []).map((t) => [taskDirectoryKey(t.cwd), t]));
      for (const target of candidates) {
        const key = taskDirectoryKey(target.cwd);
        const previous = combined.get(key);
        if (previous && !actionable(target)) continue;
        if (previous) selectedTargetIds.delete(previous.cwd);
        combined.set(key, target);
      }
      detectedTargets = [...combined.values()];
      for (const target of candidates) {
        if (actionable(target) && !existingFor(target)) selectedTargetIds.add(target.cwd);
      }
    } else {
      detectedTargets = candidates;
      selectedTargetIds = new Set(candidates.filter((t) => actionable(t) && !existingFor(t)).map((t) => t.cwd));
    }
    detectionWarning = result.warning ?? "";
    const remaining = subdirectory && !result.scanLimited
      ? pendingDirectories.filter((path) => {
          const key = taskDirectoryKey(path);
          const scope = taskDirectoryKey(subdirectory);
          return key !== scope && !key.startsWith(`${scope}/`);
        })
      : (subdirectory ? pendingDirectories : []);
    pendingDirectories = [...new Set([...remaining, ...(result.pendingDirectories ?? [])])];
    scanLimited = Boolean(subdirectory) || Boolean(result.scanLimited);
  }

  /** 跟一个识别作业：订阅事件 + 查一次当前状态（事件可能早于订阅，或作业已跑完）。
   *  完成 → 解析出 Discovery；取消 → null；失败 → reject。 */
  function followDetectJob(jobId) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let off = null;
      const settle = (ok, value) => {
        if (settled) return;
        settled = true;
        if (off) off();
        if (ok) resolve(value);
        else reject(value);
      };
      const read = async () => {
        const r = await aide.jobs.result(jobId);
        if (r.status === "running") return;
        if (r.status === "done") settle(true, r.result);
        else if (r.status === "cancelled") settle(true, null);
        else settle(false, new Error(r.error || "识别失败"));
      };
      off = aide.on(`job:${jobId}`, (e) => {
        if (!e || settled) return;
        if (e.type === "progress") {
          detectProgress = e.label || "";
          renderProgress();
        } else if (e.type === "done") {
          void read().catch((err) => settle(false, err));
        } else if (e.type === "error") {
          settle(false, new Error(e.error || "识别失败"));
        } else if (e.type === "cancelled") {
          settle(true, null);
        }
      });
      void read().catch((err) => settle(false, err));
    });
  }

  async function cancelDetect() {
    if (!detecting || !detectJobId) return;
    try {
      await aide.jobs.cancel(detectJobId);
    } catch (e) {
      error = errText(e);
      render();
    }
  }

  async function runDetect(subdirectory) {
    if (detecting || applying) return false;
    if (isDirty() && !(await save())) return false;
    detecting = true;
    detectJobId = null;
    detectProgress = "准备识别…";
    error = "";
    render();
    let ok = false;
    try {
      const { jobId } = await aide.tasks.discover(subdirectory ? { subdirectory } : undefined);
      detectJobId = jobId;
      const result = await followDetectJob(jobId);
      if (result) {
        applyDiscovery(result, subdirectory);
        ok = true;
      }
    } catch (e) {
      error = errText(e);
    } finally {
      detecting = false;
      detectJobId = null;
      detectProgress = "";
      render();
    }
    return ok;
  }

  function closeDetect() {
    if (detecting) return;
    detectedTargets = null;
    error = "";
    render();
  }

  async function confirmDetected() {
    const chosen = (detectedTargets ?? []).filter((t) => selectedTargetIds.has(t.cwd));
    if (applying || chosen.length === 0) return;
    applying = true;
    error = "";
    render();
    try {
      const next = [...configs];
      for (const target of chosen) {
        const index = next.findIndex((c) => taskDirectoryKey(c.cwd) === taskDirectoryKey(target.cwd));
        if (index < 0) {
          next.push({ ...target, id: genId() });
          continue;
        }
        const prev = next[index];
        next[index] = {
          ...prev,
          command: target.command || prev.command,
          packageCommand: target.packageCommand || prev.packageCommand,
          cleanCommand: target.cleanCommand || prev.cleanCommand,
          requiredEnv: target.sources?.length ? target.requiredEnv : prev.requiredEnv,
          sources: target.sources?.length ? target.sources : prev.sources,
        };
      }
      await aide.tasks.save(next);
      configs = next;
      const hit = next.find((c) => taskDirectoryKey(c.cwd) === taskDirectoryKey(chosen[0].cwd));
      if (hit) selectedId = hit.id;
      detectedTargets = null;
      resetDraft();
    } catch (e) {
      error = errText(e);
    } finally {
      applying = false;
      render();
    }
  }

  // ── 绑定 ──────────────────────────────────────────────────────────────────
  for (const [key, id] of Object.entries({
    name: "f-name",
    cwd: "f-cwd",
    command: "f-command",
    packageCommand: "f-package",
    cleanCommand: "f-clean",
    envFile: "f-envfile",
  })) {
    $(id).addEventListener("input", (e) => {
      if (!draft) return;
      draft[key] = e.target.value;
      updateButtons();
    });
  }
  $("f-required").addEventListener("input", (e) => {
    requiredText = e.target.value;
    updateButtons();
  });
  $("f-env").addEventListener("input", (e) => {
    envText = e.target.value;
    updateButtons();
  });
  $("form").addEventListener("submit", (e) => e.preventDefault());
  $("btn-add").addEventListener("click", () => void addNew());
  $("btn-del").addEventListener("click", () => void deleteSelected());
  $("btn-detect").addEventListener("click", () => {
    if (detecting) void cancelDetect();
    else void runDetect();
  });
  $("btn-run").addEventListener("click", () => void execute("run"));
  $("btn-stop").addEventListener("click", () => void execute("stop"));
  $("btn-package").addEventListener("click", () => void execute("package"));
  $("btn-clean").addEventListener("click", () => void execute("clean"));
  $("btn-save").addEventListener("click", () => void save());
  $("detect-close").addEventListener("click", closeDetect);
  $("detect-cancel").addEventListener("click", () => void cancelDetect());
  $("detect-confirm").addEventListener("click", () => void confirmDetected());
  $("detect-scan-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("detect-scan-input");
    const value = input.value.trim();
    if (!value || detecting || applying) return;
    if (await runDetect(value)) input.value = "";
  });

  // ── 启动 ──────────────────────────────────────────────────────────────────
  async function init() {
    try {
      configs = (await aide.tasks.list()) || [];
    } catch (e) {
      error = errText(e);
    }
    try {
      const ctx = await aide.tasks.context();
      jdk = ctx.jdk || jdk;
      workspaceRoot = ctx.workspaceRoot || "";
    } catch { /* 只读展示拿不到不影响 */ }
    try {
      states = (await aide.tasks.state()) || {};
    } catch { /* 没状态从空开始 */ }
    aide.tasks.onState((s) => {
      states = s || {};
      render();
    });
    if (!configs.find((c) => c.id === selectedId)) selectedId = configs[0]?.id ?? "";
    resetDraft();
    render();
    if (configs.length === 0) void runDetect();
  }

  init();
})();
