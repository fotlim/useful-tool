//! Tauri 命令异步化公共工具：把文件系统/子进程/系统 API 等阻塞段隔离到 blocking 线程池。

use std::future::Future;

/// 在 `spawn_blocking` 内执行阻塞逻辑，并保留可读的任务标签用于 JoinError 诊断。
pub async fn run_blocking<T, F>(label: &'static str, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    match tokio::task::spawn_blocking(task).await {
        Ok(value) => Ok(value),
        Err(err) => Err(format!("E_BLOCKING_TASK: {label}: {err}")),
    }
}

/// 等待一个可能已经被别的调用复用的 future；当前主要给单飞探测的单元测试使用。
pub async fn join_or_run<T, F, Fut>(existing: Option<Fut>, run: F) -> T
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = T>,
{
    match existing {
        Some(future) => future.await,
        None => run().await,
    }
}
