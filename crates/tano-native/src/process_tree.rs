// SPDX-License-Identifier: Apache-2.0
use std::time::Duration;

#[cfg(windows)]
pub(crate) struct ProcessTree(usize);
#[cfg(windows)]
impl ProcessTree {
    pub(crate) fn attach(pid: u32) -> Result<Self, String> {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, HANDLE},
            System::{JobObjects::*, Threading::*},
        };
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err("无法创建 CLI 进程组".into());
            }
            let guard = Self(job as usize);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of_val(&info) as u32,
            ) == 0
            {
                return Err("无法约束 CLI 子进程".into());
            }
            let process: HANDLE = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                return Err("无法访问 CLI 进程".into());
            }
            let assigned = AssignProcessToJobObject(job, process);
            CloseHandle(process);
            if assigned == 0 {
                return Err("无法约束 CLI 子进程".into());
            }
            Ok(guard)
        }
    }
    // ActiveProcesses can reach zero before the last process handle is signaled.
    // Keep handles across termination so a reused PID cannot satisfy the wait.
    fn shell_members(&self) -> Result<Vec<std::os::windows::io::OwnedHandle>, String> {
        use std::os::windows::io::{FromRawHandle, OwnedHandle};
        use windows_sys::Win32::{
            Foundation::{GetLastError, ERROR_INVALID_PARAMETER, ERROR_MORE_DATA},
            System::{JobObjects::*, Threading::*},
        };
        // JOBOBJECT_BASIC_PROCESS_ID_LIST has two DWORDs and a variable
        // number of pointer-sized IDs. Use aligned storage for both parts.
        let mut buffer = vec![0usize; 32];
        let start = std::mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList)
            / std::mem::size_of::<usize>();
        loop {
            // SAFETY: the job is owned by self. The buffer is aligned, writable
            // and at least as large as the header and one PID.
            let ok = unsafe {
                QueryInformationJobObject(
                    self.0 as _,
                    JobObjectBasicProcessIdList,
                    buffer.as_mut_ptr().cast(),
                    std::mem::size_of_val(&buffer[..]) as u32,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 {
                if unsafe { GetLastError() } == ERROR_MORE_DATA && buffer.len() < 65536 {
                    buffer.resize(buffer.len() * 2, 0);
                    continue;
                }
                return Err("无法列举终端进程组".into());
            }
            let info = unsafe { &*buffer.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>() };
            let count = info.NumberOfProcessIdsInList as usize;
            if count > buffer.len() - start || info.NumberOfAssignedProcesses as usize != count {
                return Err("终端进程组列表不完整".into());
            }
            let mut handles = Vec::with_capacity(count);
            for &pid in &buffer[start..start + count] {
                let handle = unsafe {
                    OpenProcess(
                        PROCESS_SYNCHRONIZE | PROCESS_QUERY_INFORMATION,
                        0,
                        pid as u32,
                    )
                };
                if handle.is_null() {
                    // A process may already have exited between enumeration and open.
                    if unsafe { GetLastError() } == ERROR_INVALID_PARAMETER {
                        continue;
                    }
                    return Err("无法观察终端子进程".into());
                }
                // SAFETY: successful OpenProcess returned a new owned handle.
                let owned = unsafe { OwnedHandle::from_raw_handle(handle) };
                // Do not wait on an unrelated process that reused a PID before OpenProcess.
                let mut member = 0;
                if unsafe { IsProcessInJob(handle, self.0 as _, &mut member) } == 0 {
                    return Err("无法确认终端子进程归属".into());
                }
                if member != 0 {
                    handles.push(owned);
                }
            }
            return Ok(handles);
        }
    }

    pub(crate) async fn finish_shell(self) -> Result<(), String> {
        tokio::task::spawn_blocking(move || {
            self.finish_shell_until(std::time::Instant::now() + Duration::from_secs(3))
        })
        .await
        .map_err(|_| "等待终端进程退出失败")?
    }

    // Window retirement is synchronous, including when called on a runtime
    // thread. Never wait for another future on that runtime to release a job.
    pub(crate) fn finish_shell_until(&self, deadline: std::time::Instant) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::{
            Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject,
        };
        let handles = self.shell_members();
        self.terminate()?;
        while !self.empty()? {
            if std::time::Instant::now() >= deadline {
                return Err("终端进程组仍在退出".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        for handle in handles? {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            let millis = remaining.as_millis().min(3000) as u32;
            // SAFETY: this owned process handle stays valid for the bounded wait.
            if unsafe { WaitForSingleObject(handle.as_raw_handle(), millis) } != WAIT_OBJECT_0 {
                return Err("无法确认终端子进程退出".into());
            }
        }
        Ok(())
    }

    fn terminate(&self) -> Result<(), String> {
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        if unsafe { TerminateJobObject(self.0 as _, 1) } == 0 {
            return Err("无法停止本机查询进程组".into());
        }
        Ok(())
    }

    fn empty(&self) -> Result<bool, String> {
        use windows_sys::Win32::System::JobObjects::*;
        let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
        let ok = unsafe {
            QueryInformationJobObject(
                self.0 as _,
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as _,
                std::mem::size_of_val(&info) as u32,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err("无法确认本机查询进程退出".into());
        }
        Ok(info.ActiveProcesses == 0)
    }

    /// Wait for all children to release mapped files before a read-only plugin query returns.
    pub(crate) async fn terminate_and_wait(&self) -> Result<(), String> {
        self.terminate()?;
        for _ in 0..300 {
            if self.empty()? {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Err("本机查询进程仍在退出，请稍后重试".into())
    }
}
#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0 as _);
        }
    }
}
