use serde::Serialize;
use std::path::Path;
use std::process::Command;
use crate::process_ext::CommandExtHidden;

#[derive(Serialize, Debug)]
pub struct GitFileStatus {
    pub path: String,
    pub status: String, // "M", "A", "D", "??"
}

#[derive(Serialize, Debug)]
pub struct GitCommitInfo {
    pub hash: String,
    pub author: String,
    pub date: String,
    pub message: String,
    pub parents: Vec<String>,
}

pub struct GitManager;

impl GitManager {
    pub fn new() -> Self {
        Self
    }

    pub fn get_status<P: AsRef<Path>>(&self, repo_path: P) -> Result<Vec<GitFileStatus>, String> {
        let output = Command::new("git")
            .hidden()
            .arg("status")
            .arg("--porcelain")
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to execute git: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut results = Vec::new();

        for line in stdout.lines() {
            if line.len() > 3 {
                let status = line[0..2].to_string();
                let path = line[3..].to_string();
                results.push(GitFileStatus { path, status });
            }
        }

        Ok(results)
    }

    pub fn stage<P: AsRef<Path>>(&self, repo_path: P, file_path: &str) -> Result<(), String> {
        let status = Command::new("git")
            .hidden()
            .arg("add")
            .arg(file_path)
            .current_dir(repo_path)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Git add failed".to_string())
        }
    }

    pub fn unstage<P: AsRef<Path>>(&self, repo_path: P, file_path: &str) -> Result<(), String> {
        let status = Command::new("git")
            .hidden()
            .arg("reset")
            .arg("HEAD")
            .arg(file_path)
            .current_dir(repo_path)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Git reset failed".to_string())
        }
    }

    pub fn commit<P: AsRef<Path>>(&self, repo_path: P, message: &str) -> Result<(), String> {
        let status = Command::new("git")
            .hidden()
            .arg("commit")
            .arg("-m")
            .arg(message)
            .current_dir(repo_path)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Git commit failed".to_string())
        }
    }

    pub fn get_history<P: AsRef<Path>>(&self, repo_path: P) -> Result<Vec<GitCommitInfo>, String> {
        let output = Command::new("git")
            .hidden()
            .arg("log")
            .arg("--format=%H|%an|%ai|%s|%P")
            .arg("-n")
            .arg("50")
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to execute git log: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut history = Vec::new();

        for line in stdout.lines() {
            let parts: Vec<&str> = line.split('|').collect();
            if parts.len() >= 4 {
                history.push(GitCommitInfo {
                    hash: parts[0].to_string(),
                    author: parts[1].to_string(),
                    date: parts[2].to_string(),
                    message: parts[3].to_string(),
                    parents: parts
                        .get(4)
                        .unwrap_or(&"")
                        .split_whitespace()
                        .map(|s| s.to_string())
                        .collect(),
                });
            }
        }

        Ok(history)
    }
    pub fn revert_commit<P: AsRef<Path>>(&self, repo_path: P, hash: &str) -> Result<(), String> {
        let status = Command::new("git")
            .hidden()
            .arg("revert")
            .arg("--no-edit")
            .arg(hash)
            .current_dir(repo_path)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Git revert failed".to_string())
        }
    }

    pub fn stash_changes<P: AsRef<Path>>(&self, repo_path: P) -> Result<(), String> {
        let status = Command::new("git")
            .hidden()
            .arg("stash")
            .current_dir(repo_path)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Git stash failed".to_string())
        }
    }

    pub fn pop_stash<P: AsRef<Path>>(&self, repo_path: P) -> Result<(), String> {
        let status = Command::new("git")
            .hidden()
            .arg("stash")
            .arg("pop")
            .current_dir(repo_path)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Git stash pop failed".to_string())
        }
    }

    pub fn get_unmerged_files<P: AsRef<Path>>(&self, repo_path: P) -> Result<Vec<String>, String> {
        let output = Command::new("git")
            .hidden()
            .arg("diff")
            .arg("--name-only")
            .arg("--diff-filter=U")
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to execute git: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        Ok(stdout.lines().map(|s| s.to_string()).collect())
    }

    pub fn clone<P: AsRef<Path>>(&self, url: &str, dest: P) -> Result<(), String> {
        let status = Command::new("git")
            .hidden()
            .arg("clone")
            .arg(url)
            .arg(".")
            .current_dir(dest)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Git clone failed".to_string())
        }
    }

    pub fn push<P: AsRef<Path>>(&self, repo_path: P) -> Result<String, String> {
        let output = Command::new("git")
            .hidden()
            .arg("push")
            .current_dir(repo_path)
            .output()
            .map_err(|e| e.to_string())?;
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        if output.status.success() {
            Ok(if stdout.is_empty() { stderr } else { stdout })
        } else {
            Err(if stderr.is_empty() { stdout } else { stderr })
        }
    }

    pub fn pull<P: AsRef<Path>>(&self, repo_path: P) -> Result<String, String> {
        let output = Command::new("git")
            .hidden()
            .arg("pull")
            .arg("--ff-only")
            .current_dir(repo_path)
            .output()
            .map_err(|e| e.to_string())?;
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        if output.status.success() {
            Ok(if stdout.is_empty() { stderr } else { stdout })
        } else {
            Err(if stderr.is_empty() { stdout } else { stderr })
        }
    }

    pub fn fetch<P: AsRef<Path>>(&self, repo_path: P) -> Result<String, String> {
        let output = Command::new("git")
            .hidden()
            .arg("fetch")
            .arg("--all")
            .arg("--prune")
            .current_dir(repo_path)
            .output()
            .map_err(|e| e.to_string())?;
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        if output.status.success() {
            Ok(if stdout.is_empty() { stderr } else { stdout })
        } else {
            Err(if stderr.is_empty() { stdout } else { stderr })
        }
    }

    pub fn get_commit_diff<P: AsRef<Path>>(
        &self,
        repo_path: P,
        hash: &str,
    ) -> Result<String, String> {
        let output = Command::new("git")
            .hidden()
            .arg("show")
            .arg("--format=")
            .arg(hash)
            .current_dir(repo_path)
            .output()
            .map_err(|e| format!("Failed to execute git show: {}", e))?;

        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string());
        }

        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }
}

/// What a run records about the project's repository (docs/mvs/modules/22-code-search-git.md M-CD-1): the commit,
/// the branch, and whether anything is uncommitted. The app's own state in the folder does not count (`APP_STATE`:
/// DLWAY's records change during every run). Read-only and safe in a folder that is not trusted: no fsmonitor, no hooks, no locks taken.
#[derive(Serialize, Debug, PartialEq)]
pub struct ProjectGitState {
    pub head: String,
    pub branch: Option<String>,
    pub dirty: bool,
}

fn git_read(repo: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .hidden()
        .args(["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "--no-optional-locks"])
        .args(args)
        .current_dir(repo)
        .output()
        .ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).to_string())
}

pub fn project_state(repo: &Path) -> Option<ProjectGitState> {
    let head = git_read(repo, &["rev-parse", "--verify", "HEAD"])?.trim().to_string();
    if head.is_empty() {
        return None;
    }
    let branch = git_read(repo, &["branch", "--show-current"]).map(|b| b.trim().to_string()).filter(|b| !b.is_empty());
    let status = git_read(repo, &["status", "--porcelain=v1", "--untracked-files=normal"]).unwrap_or_default();
    Some(ProjectGitState { head, branch, dirty: porcelain_dirty(&status) })
}

/// Folders and files the app itself keeps in a project while it is open: DLWAY's records, and the IDE's own state
/// (the `.aim` and `.kortex` stores, Cursor-compatibility's debug log). A change there is not a change to the project.
const APP_STATE: [&str; 4] = [".dlway", ".aim", ".kortex", ".cursor/debug.log"];

/// True when a `git status --porcelain` listing names a change outside the app's own state.
pub fn porcelain_dirty(status: &str) -> bool {
    status.lines().filter(|l| l.len() > 3).any(|line| {
        let path = line[3..].trim().trim_matches('"');
        // A rename is "old -> new": the new name decides.
        let path = path.rsplit(" -> ").next().unwrap_or(path);
        !APP_STATE.iter().any(|own| path == *own || path.starts_with(&format!("{own}/")))
    })
}

#[cfg(test)]
mod project_state_tests {
    use super::*;

    #[test]
    fn dlway_records_alone_do_not_make_a_project_dirty() {
        assert!(!porcelain_dirty(""));
        assert!(!porcelain_dirty(" M .dlway/project.db\n?? .dlway/store/x.bin\n"));
        assert!(porcelain_dirty(" M .dlway/project.db\n M train.py\n"));
        assert!(porcelain_dirty("?? data/new.csv\n"));
        assert!(porcelain_dirty("R  old.py -> new.py\n"));
        assert!(!porcelain_dirty("R  notes.txt -> .dlway/notes.txt\n"));
        assert!(!porcelain_dirty(" M .aim/memory.aim\n M .cursor/debug.log\n?? .kortex/knowledge/a\n"));
        assert!(porcelain_dirty(" M .cursor/rules/style.mdc\n"));
    }
}
