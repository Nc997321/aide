//! Host 作业：应用让 Host 替它做的长任务——不一定是 OS 进程（例如「识别项目任务」：本地扫描 +
//! 模型分析）。与 [`super::process::ProcessPool`] 的进程并列，合成「应用活动清单」：
//! `app_process_list` 返回进程 + 作业；标题栏徽标与应用面板顶条读同一份。
//!
//! 作业带状态、可选进度与取消。界面订阅 `job:<id>` 事件拿进度与终态，完成后再调 `jobs.result`
//! 取正文——正文不经过事件总线（与进程输出同一条口径）。作业记在应用名下，面板关了照跑。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};

/// 跑完的作业留这么久，供界面回来看结果；之后忘掉（同进程池）。
const KEEP_FINISHED: Duration = Duration::from_secs(600);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ratio: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Done,
    Failed,
    Cancelled,
}

struct State {
    running: bool,
    progress: Option<Progress>,
    outcome: Option<Outcome>,
    /// 正文不进事件总线：完成时留在这里，界面凭 `jobs.result` 来取。
    result: Option<Value>,
    error: Option<String>,
    ended: Option<(Instant, u64)>,
}

struct Job {
    id: String,
    app_id: String,
    workspace: PathBuf,
    title: String,
    cancellable: bool,
    started_at: u64,
    cancel: AtomicBool,
    state: Mutex<State>,
}

impl Job {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn info(&self) -> JobInfo {
        let st = self.state();
        let outcome = st.outcome;
        JobInfo {
            kind: "job",
            run_id: self.id.clone(),
            app_id: self.app_id.clone(),
            workspace: self.workspace.to_string_lossy().into_owned(),
            command: self.title.clone(),
            title: self.title.clone(),
            cwd: String::new(),
            started_at: self.started_at,
            running: st.running,
            code: match outcome {
                Some(Outcome::Done) => Some(0),
                Some(Outcome::Failed) => Some(1),
                _ => None,
            },
            killed: outcome == Some(Outcome::Cancelled),
            ended_at: st.ended.map(|(_, at)| at),
            progress: st.progress.clone(),
            cancellable: self.cancellable,
            outcome,
        }
    }
}

/// 一个作业给外面看的样子。字段与 [`super::process::ProcessInfo`] 同形（`kind` 区分二者），
/// 前端合成同一份「应用活动清单」。
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JobInfo {
    kind: &'static str,
    pub run_id: String,
    pub app_id: String,
    pub workspace: String,
    /// 与进程条目同形的展示位：作业填标题。
    pub command: String,
    pub title: String,
    pub cwd: String,
    pub started_at: u64,
    pub running: bool,
    pub code: Option<i32>,
    pub killed: bool,
    pub ended_at: Option<u64>,
    pub progress: Option<Progress>,
    pub cancellable: bool,
    pub outcome: Option<Outcome>,
}

#[derive(Default)]
pub struct JobPool {
    jobs: Arc<Mutex<HashMap<String, Arc<Job>>>>,
    next: AtomicU64,
}

impl JobPool {
    fn all(&self) -> Vec<Arc<Job>> {
        let mut jobs = self.jobs.lock().unwrap_or_else(PoisonError::into_inner);
        jobs.retain(|_, j| j.state().ended.is_none_or(|(at, _)| at.elapsed() < KEEP_FINISHED));
        let mut list: Vec<_> = jobs.values().cloned().collect();
        list.sort_by_key(|j| j.started_at);
        list
    }

    /// 登记一个正在跑的作业，返回给调用方汇报进度、结束它用的句柄。
    pub fn start(&self, app_id: &str, workspace: &Path, title: impl Into<String>, cancellable: bool) -> JobHandle {
        let id = format!("j{}", self.next.fetch_add(1, Ordering::Relaxed));
        let job = Arc::new(Job {
            id: id.clone(),
            app_id: app_id.to_string(),
            workspace: workspace.to_path_buf(),
            title: title.into(),
            cancellable,
            started_at: now_ms(),
            cancel: AtomicBool::new(false),
            state: Mutex::new(State {
                running: true,
                progress: None,
                outcome: None,
                result: None,
                error: None,
                ended: None,
            }),
        });
        self.jobs.lock().unwrap_or_else(PoisonError::into_inner).insert(id, Arc::clone(&job));
        JobHandle { job }
    }

    pub fn list_all(&self) -> Vec<JobInfo> {
        self.all().iter().map(|j| j.info()).collect()
    }

    /// 应用自己的作业（按 id + 应用归属，不泄露别的应用的作业在不在）。
    fn owned(&self, app_id: &str, job_id: &str) -> Result<Arc<Job>, String> {
        self.all()
            .into_iter()
            .find(|j| j.id == job_id && j.app_id == app_id)
            .ok_or_else(|| format!("没有这个任务：{job_id}"))
    }

    /// 应用请求取消自己的作业：置取消标志，由作业自己在下一个检查点收尾。
    pub fn cancel(&self, app_id: &str, job_id: &str) -> Result<(), String> {
        let job = self.owned(app_id, job_id)?;
        if !job.cancellable {
            return Err(format!("「{}」不能取消", job.title));
        }
        job.cancel.store(true, Ordering::Relaxed);
        Ok(())
    }

    /// 用户在 Aide 自己的清单里点了取消：不问是哪个应用的。
    pub fn cancel_any(&self, job_id: &str) -> Result<(), String> {
        let job = self
            .all()
            .into_iter()
            .find(|j| j.id == job_id)
            .ok_or_else(|| format!("没有这个任务：{job_id}"))?;
        if !job.cancellable {
            return Err(format!("「{}」不能取消", job.title));
        }
        job.cancel.store(true, Ordering::Relaxed);
        Ok(())
    }

    /// 作业的结果：`{ status: "running" | "done" | "failed" | "cancelled", result?, error? }`。
    pub fn result(&self, app_id: &str, job_id: &str) -> Result<Value, String> {
        let job = self.owned(app_id, job_id)?;
        let st = job.state();
        let status = if st.running {
            "running"
        } else {
            match st.outcome {
                Some(Outcome::Done) => "done",
                Some(Outcome::Failed) => "failed",
                Some(Outcome::Cancelled) => "cancelled",
                None => "running",
            }
        };
        Ok(json!({
            "status": status,
            "result": st.result.clone(),
            "error": st.error.clone(),
        }))
    }

    /// 应用被禁用 / 卸载：它的作业一并请求取消。
    pub fn stop_app(&self, app_id: &str) {
        for job in self.all().iter().filter(|j| j.app_id == app_id) {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }

    /// 满足条件的应用的作业一并取消（开发态应用随工作区卸载时用）。
    pub fn stop_where(&self, gone: &dyn Fn(&str) -> bool) {
        for job in self.all().iter().filter(|j| gone(&j.app_id)) {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn cancel_all(&self) {
        for job in self.all() {
            job.cancel.store(true, Ordering::Relaxed);
        }
    }
}

/// 作业句柄：只有登记它的调用方拿得到，用来报进度、查取消、收尾。
#[derive(Clone)]
pub struct JobHandle {
    job: Arc<Job>,
}

impl JobHandle {
    pub fn id(&self) -> &str {
        &self.job.id
    }

    pub fn is_cancelled(&self) -> bool {
        self.job.cancel.load(Ordering::Relaxed)
    }

    /// 更新进度（界面清单下一次刷新就能看到；调用方另外通知应用）。
    pub fn progress(&self, label: &str, ratio: Option<f64>) {
        let mut st = self.job.state();
        if !st.running {
            return;
        }
        st.progress = Some(Progress { label: label.to_string(), ratio: ratio.map(|r| r.clamp(0.0, 1.0)) });
    }

    /// 收尾。已请求取消的作业按取消算；其余按 Ok / Err 记完成或失败。
    pub fn finish(&self, result: Result<Value, String>) {
        let mut st = self.job.state();
        if !st.running {
            return;
        }
        st.running = false;
        st.ended = Some((Instant::now(), now_ms()));
        if self.is_cancelled() {
            st.outcome = Some(Outcome::Cancelled);
            st.error = Some("已取消".into());
        } else {
            match result {
                Ok(value) => {
                    st.outcome = Some(Outcome::Done);
                    st.result = Some(value);
                }
                Err(e) => {
                    st.outcome = Some(Outcome::Failed);
                    st.error = Some(e);
                }
            }
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pool_with_job() -> (JobPool, JobHandle) {
        let pool = JobPool::default();
        let job = pool.start("tasks", Path::new("/ws/a"), "识别项目任务", true);
        (pool, job)
    }

    #[test]
    fn a_job_shows_up_lists_progress_and_keeps_its_result_out_of_events() {
        let (pool, job) = pool_with_job();
        assert_eq!(pool.list_all().len(), 1);
        job.progress("模型分析 1/3", Some(0.33));
        let info = &pool.list_all()[0];
        assert_eq!(info.kind, "job");
        assert!(info.running);
        assert_eq!(info.title, "识别项目任务");
        assert_eq!(info.progress.as_ref().map(|p| p.label.as_str()), Some("模型分析 1/3"));
        assert_eq!(pool.result("tasks", job.id()).unwrap()["status"], "running");

        job.finish(Ok(json!({ "candidates": [] })));
        let info = &pool.list_all()[0];
        assert!(!info.running);
        assert_eq!(info.outcome, Some(Outcome::Done));
        assert_eq!(info.code, Some(0));
        let got = pool.result("tasks", job.id()).unwrap();
        assert_eq!(got["status"], "done");
        assert_eq!(got["result"], json!({ "candidates": [] }));
        // 别的应用拿不到这个作业的结果，也取消不了它
        assert!(pool.result("other", job.id()).unwrap_err().contains("没有这个任务"));
        assert!(pool.cancel("other", job.id()).unwrap_err().contains("没有这个任务"));
    }

    #[test]
    fn cancelling_flags_the_job_and_finish_records_cancelled() {
        let (pool, job) = pool_with_job();
        pool.cancel("tasks", job.id()).unwrap();
        assert!(job.is_cancelled());
        job.finish(Err("已取消".into()));
        let info = &pool.list_all()[0];
        assert_eq!(info.outcome, Some(Outcome::Cancelled));
        assert!(info.killed);
        assert_eq!(info.code, None);
        let got = pool.result("tasks", job.id()).unwrap();
        assert_eq!(got["status"], "cancelled");
        assert_eq!(got["error"], "已取消");
    }

    #[test]
    fn failures_keep_the_error_and_uncancellable_jobs_refuse_cancel() {
        let pool = JobPool::default();
        let fixed = pool.start("tasks", Path::new("/ws/a"), "固定任务", false);
        assert!(pool.cancel("tasks", fixed.id()).unwrap_err().contains("不能取消"));
        fixed.finish(Err("模型运行时未返回结果".into()));
        let got = pool.result("tasks", fixed.id()).unwrap();
        assert_eq!(got["status"], "failed");
        assert_eq!(got["error"], "模型运行时未返回结果");
        assert!(got["result"].is_null());
    }

    #[test]
    fn disabling_an_app_cancels_its_running_jobs() {
        let (pool, job) = pool_with_job();
        let other = pool.start("notes", Path::new("/ws/a"), "别的应用", true);
        pool.stop_app("tasks");
        assert!(job.is_cancelled());
        assert!(!other.is_cancelled());
        pool.cancel_all();
        assert!(other.is_cancelled());
    }
}
