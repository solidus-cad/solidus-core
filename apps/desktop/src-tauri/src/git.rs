//! Git repository of a cadycam project (modules/project/src/engine/git.ts): the system `git` runs a few fixed
//! commands in a project folder. The arguments are checked again here with the same rules as `checkGitArgs`: no
//! `-c`, no free options, paths inside the project folder, remotes over https, ssh, file or a local path only.
//! The folder must be a cadycam project (`.cadycam/project.json`). Hooks and the `ext::` transport are disabled.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

const LOG_FORMAT: &str = "--format=%H%x1f%an%x1f%aI%x1f%s%x1f%(trailers:key=Cadycam-Version,valueonly,separator=%x1d)%x1e";
const TAG_FORMAT: &str = "--format=%(refname:strip=2)%1f%(contents)%1e";
const TAG_NAME_FORMAT: &str = "--format=%(refname:strip=2)";
const TAG_REFS: &str = "refs/tags/cadycam/";
const TAG_MESSAGE_FILE: &str = ".cadycam/cache/tag-message.txt";
const TAG_ARCHIVE_FILE: &str = ".cadycam/cache/tag-archive.zip";
const ENV_KEYS: [&str; 4] = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"];

#[derive(Serialize)]
pub struct GitOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

fn remote_name(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 64 && b[0].is_ascii_alphanumeric() && b.iter().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(c))
}

fn branch(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 100
        && b[0].is_ascii_alphanumeric()
        && b.iter().all(|c| c.is_ascii_alphanumeric() || b"._/-".contains(c))
        && !s.contains("..")
        && !s.contains("//")
        && !s.ends_with('/')
        && !s.ends_with(".lock")
}

/// `[A-Za-z0-9][A-Za-z0-9<extra>]*` of at least one character.
fn word(s: &str, extra: &str) -> bool {
    let mut c = s.chars();
    c.next().is_some_and(|f| f.is_ascii_alphanumeric()) && c.all(|x| x.is_ascii_alphanumeric() || extra.contains(x))
}

/// Host with an optional port.
fn host_port(s: &str) -> bool {
    match s.split_once(':') {
        Some((h, p)) => word(h, ".-") && !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()),
        None => word(s, ".-"),
    }
}

fn repo_path(s: &str) -> bool {
    s.chars().all(|x| x.is_ascii_alphanumeric() || "._~%/+-".contains(x)) && !s.contains("..")
}

/// Same rule as URL_RE (git.ts): https, ssh or scp-like `user@host:path`; no credentials, local paths or `ext::`.
fn url(s: &str) -> bool {
    if let Some(rest) = s.strip_prefix("https://") {
        let Some((host, path)) = rest.split_once('/') else { return false };
        return host_port(host) && repo_path(path);
    }
    if let Some(rest) = s.strip_prefix("ssh://") {
        let Some((auth, path)) = rest.split_once('/') else { return false };
        let host = match auth.split_once('@') {
            Some((user, host)) => {
                if !word(user, "._-") {
                    return false;
                }
                host
            }
            None => auth,
        };
        return host_port(host) && repo_path(path);
    }
    let Some((user, rest)) = s.split_once('@') else { return false };
    let Some((host, path)) = rest.split_once(':') else { return false };
    word(user, "._-") && word(host, ".-") && repo_path(path)
}

fn rel_path(p: &str) -> bool {
    if p == "." {
        return true;
    }
    if p.is_empty() || p.contains('\0') || p.contains('\\') || p.starts_with('/') || p.starts_with('-') {
        return false;
    }
    let b = p.as_bytes();
    if b.len() > 1 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        return false;
    }
    let segs: Vec<&str> = p.split('/').collect();
    segs[0] != ".git" && segs.iter().all(|s| !s.is_empty() && *s != "." && *s != "..")
}

/// Version tag `cadycam/<docId>/<n>-<12 hex>` (same rule as `validVersionTag`, git.ts).
fn version_tag(s: &str) -> bool {
    let parts: Vec<&str> = s.split('/').collect();
    if parts.len() != 3 || parts[0] != "cadycam" {
        return false;
    }
    let doc = parts[1].as_bytes();
    let ok_doc = !doc.is_empty() && doc.len() <= 64 && doc.iter().all(|c| c.is_ascii_alphanumeric() || b"_-".contains(c));
    let Some((n, id)) = parts[2].split_once('-') else { return false };
    let ok_n = !n.is_empty() && n.len() <= 6 && !n.starts_with('0') && n.bytes().all(|c| c.is_ascii_digit());
    let ok_id = id.len() == 12 && id.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
    ok_doc && ok_n && ok_id
}

fn text(s: &str) -> bool {
    !s.is_empty() && s.len() <= 10000 && !s.contains('\0')
}

/// Same rules as `checkGitArgs` (git.ts).
pub fn check_args(args: &[String]) -> bool {
    let Some((sub, a)) = args.split_first() else { return false };
    let a: Vec<&str> = a.iter().map(String::as_str).collect();
    let is = |xs: &[&str]| a == xs;
    match sub.as_str() {
        "clone" => a.len() == 3 && a[0] == "--" && url(a[1]) && a[2] == ".",
        "init" => is(&[]) || (a.len() == 2 && a[0] == "-b" && branch(a[1])),
        "status" => is(&["--porcelain=v1", "-b", "-z"]),
        "add" => a.len() >= 3 && a[0] == "-A" && a[1] == "--" && a[2..].iter().all(|p| rel_path(p)),
        "commit" => a.len() == 3 && a[0] == "--no-gpg-sign" && a[1] == "-m" && text(a[2]),
        "pull" => (a.len() == 1 || (a.len() == 3 && remote_name(a[1]) && branch(a[2]))) && (a[0] == "--ff-only" || a[0] == "--rebase"),
        "push" => {
            let b: &[&str] = if a.first() == Some(&"--follow-tags") { &a[1..] } else { &a[..] };
            // HEAD to a pull request branch of cadycam (a proposal pushed for review, never forced).
            let pr = |r: &str| r.strip_prefix("HEAD:refs/heads/").is_some_and(|x| x.starts_with("cadycam-pr/") && branch(x));
            (b.len() == 2 && remote_name(b[0]) && (branch(b[1]) || pr(b[1]))) || (b.len() == 3 && b[0] == "-u" && remote_name(b[1]) && branch(b[2]))
        }
        "tag" => a.len() == 7 && a[0] == "-a" && a[1] == "-f" && a[2] == "--no-sign" && a[3] == "-F" && a[4] == TAG_MESSAGE_FILE && version_tag(a[5]) && a[6] == "HEAD",
        "archive" => {
            a.len() == 6
                && a[0] == "--format=zip"
                && a[1] == "-o"
                && a[2] == TAG_ARCHIVE_FILE
                && a[3].strip_prefix("refs/tags/").is_some_and(version_tag)
                && a[4] == "--"
                && a[5] != "."
                && rel_path(a[5])
        }
        "for-each-ref" => is(&[TAG_FORMAT, TAG_REFS]) || is(&["--no-merged", "HEAD", TAG_NAME_FORMAT, TAG_REFS]),
        "rm" => is(&["-r", "-q", "--cached", "--ignore-unmatch", "--", ".cadycam/objects", ".cadycam/versions"]),
        "log" => {
            a.len() == 3 && a[0] == "-n" && !a[1].is_empty() && a[1].len() <= 4 && !a[1].starts_with('0') && a[1].bytes().all(|c| c.is_ascii_digit()) && a[2] == LOG_FORMAT
        }
        "remote" => is(&["-v"]) || (a.len() == 3 && (a[0] == "add" || a[0] == "set-url") && remote_name(a[1]) && url(a[2])),
        "checkout" => a.len() == 3 && (a[0] == "--ours" || a[0] == "--theirs") && a[1] == "--" && a[2] != "." && rel_path(a[2]),
        "rebase" => is(&["--abort"]) || is(&["--continue"]) || is(&["--show-current-patch"]),
        "merge" => is(&["--abort"]),
        "rev-parse" => is(&["--abbrev-ref", "HEAD"]) || is(&["--is-inside-work-tree"]),
        // A named remote only (no URL, no refspec, no option).
        "fetch" => a.len() == 1 && remote_name(a[0]),
        // Local branch back to its remote branch, never --hard (a proposal refused on the forge).
        "reset" => a.len() == 2 && a[0] == "--keep" && a[1].split_once('/').is_some_and(|(r, b)| remote_name(r) && branch(b)),
        _ => false,
    }
}

/// A cadycam project folder: absolute, existing, with `.cadycam/project.json`.
fn project_root(root: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(root);
    if !p.is_absolute() || !p.join(".cadycam").join("project.json").is_file() {
        return Err(format!("not a project folder: {root}"));
    }
    p.canonicalize().map_err(|e| e.to_string())
}

fn command(root: &Path, args: &[String], env: &HashMap<String, String>) -> Command {
    let mut cmd = Command::new("git");
    // No hooks, no external transports, whatever the repository's own config says.
    // Never signed either (commit.gpgSign, tag.gpgSign of the user would stop a rebase or a tag waiting for a key).
    cmd.args(["-c", "core.hooksPath=.cadycam-no-hooks", "-c", "protocol.ext.allow=never", "-c", "core.quotepath=false"]);
    cmd.args(["-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", "-c", "tag.forceSignAnnotated=false"]);
    // Symbolic links of a repository are checked out as plain files: none can point the project files elsewhere.
    cmd.args(["-c", "core.symlinks=false"]);
    // A folder opened from an archive may carry its own .git/config: no fsmonitor program from it.
    cmd.args(["-c", "core.fsmonitor=false"]);
    cmd.args(args).current_dir(root);
    cmd.env("GIT_TERMINAL_PROMPT", "0").env("GIT_EDITOR", "true").env("GIT_MERGE_AUTOEDIT", "no");
    for (k, v) in env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[tauri::command]
pub async fn git_run(root: String, args: Vec<String>, env: Option<HashMap<String, String>>) -> Result<GitOutput, String> {
    if !check_args(&args) {
        return Err(format!("git command refused: {}", args.first().map(String::as_str).unwrap_or("")));
    }
    let env = env.unwrap_or_default();
    if env.iter().any(|(k, v)| !ENV_KEYS.contains(&k.as_str()) || v.len() > 200 || v.contains(['\0', '\n', '\r'])) {
        return Err("git environment refused".into());
    }
    let root = project_root(&root)?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = command(&root, &args, &env).output().map_err(|e| format!("git: {e}"))?;
        Ok(GitOutput { code: out.status.code().unwrap_or(-1), stdout: String::from_utf8_lossy(&out.stdout).into_owned(), stderr: String::from_utf8_lossy(&out.stderr).into_owned() })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Clones an https or ssh repository into `dest` (absolute; created, or an empty folder). Credentials stay with the
/// system git (credential helper, ssh agent): nothing is stored here.
#[tauri::command]
pub async fn git_clone(dest: String, url: String) -> Result<GitOutput, String> {
    let args = vec!["clone".to_string(), "--".to_string(), url.clone(), ".".to_string()];
    if !check_args(&args) {
        return Err(format!("git url refused: {url}"));
    }
    let d = PathBuf::from(&dest);
    if !d.is_absolute() || d.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err(format!("folder refused: {dest}"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        if std::fs::read_dir(&d).map_err(|e| e.to_string())?.next().is_some() {
            return Err(format!("folder not empty: {dest}"));
        }
        let out = command(&d, &args, &HashMap::new()).output().map_err(|e| format!("git: {e}"))?;
        Ok(GitOutput { code: out.status.code().unwrap_or(-1), stdout: String::from_utf8_lossy(&out.stdout).into_owned(), stderr: String::from_utf8_lossy(&out.stderr).into_owned() })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Is the system `git` installed? (version string, or None)
#[tauri::command]
pub async fn git_version() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut cmd = Command::new("git");
        cmd.arg("--version");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        cmd.output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(xs: &[&str]) -> Vec<String> {
        xs.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn allowed_forms_only() {
        assert!(check_args(&s(&["status", "--porcelain=v1", "-b", "-z"])));
        assert!(check_args(&s(&["add", "-A", "--", "."])));
        assert!(!check_args(&s(&["add", "-A", "--", "../x"])));
        assert!(!check_args(&s(&["add", "-A", "--", ".git/config"])));
        assert!(check_args(&s(&["commit", "--no-gpg-sign", "-m", "--amend"])));
        assert!(!check_args(&s(&["commit", "-m", "x"])));
        assert!(!check_args(&s(&["commit", "--amend"])));
        assert!(!check_args(&s(&["-c", "core.hooksPath=/tmp", "status"])));
        assert!(check_args(&s(&["pull", "--rebase"])));
        assert!(!check_args(&s(&["pull", "--upload-pack=x"])));
        assert!(check_args(&s(&["push", "-u", "origin", "main"])));
        assert!(!check_args(&s(&["push", "--force", "origin", "main"])));
        assert!(check_args(&s(&["push", "--follow-tags", "-u", "origin", "main"])));
        assert!(check_args(&s(&["push", "--follow-tags", "origin", "HEAD:refs/heads/cadycam-pr/d1/fork/ana/essai"])));
        assert!(!check_args(&s(&["push", "--follow-tags", "origin", "HEAD:refs/heads/main"])));
        assert!(!check_args(&s(&["push", "origin", "+HEAD:refs/heads/cadycam-pr/d1/x"])));
        assert!(!check_args(&s(&["push", "-u", "origin", "HEAD:refs/heads/cadycam-pr/d1/x"])));
        assert!(check_args(&s(&["tag", "-a", "-f", "--no-sign", "-F", TAG_MESSAGE_FILE, "cadycam/d1/3-0123456789ab", "HEAD"])));
        assert!(!check_args(&s(&["tag", "-a", "-f", "-F", TAG_MESSAGE_FILE, "cadycam/d1/3-0123456789ab", "HEAD"])));
        assert!(!check_args(&s(&["tag", "-a", "-f", "--no-sign", "-F", TAG_MESSAGE_FILE, "v1.0", "HEAD"])));
        let arch = |r: &str, p: &str| check_args(&s(&["archive", "--format=zip", "-o", TAG_ARCHIVE_FILE, r, "--", p]));
        assert!(arch("refs/tags/cadycam/d1/3-0123456789ab", "a/b.vpart.d"));
        assert!(!arch("HEAD", "a/b.vpart.d"));
        assert!(!arch("refs/tags/cadycam/d1/3-0123456789ab", "../x"));
        assert!(!arch("refs/tags/cadycam/d1/3-0123456789ab", "--remote=x"));
        assert!(!arch("refs/tags/cadycam/d1/3-0123456789ab", "."));
        assert!(!check_args(&s(&["tag", "-d", "cadycam/d1/3-0123456789ab"])));
        assert!(check_args(&s(&["for-each-ref", TAG_FORMAT, TAG_REFS])));
        assert!(!check_args(&s(&["for-each-ref", "--format=%(contents)", "refs/heads/"])));
        assert!(check_args(&s(&["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ".cadycam/objects", ".cadycam/versions"])));
        assert!(!check_args(&s(&["rm", "-r", "--", "."])));
        assert!(check_args(&s(&["remote", "add", "origin", "https://github.com/a/b.git"])));
        for u in ["https://github.com/a/b.git", "https://gitea.example.org:3000/team/robot", "git@gitlab.com:a/b.git", "ssh://git@codeberg.org/a/b.git"] {
            assert!(check_args(&s(&["clone", "--", u, "."])), "{u}");
            assert!(check_args(&s(&["remote", "set-url", "origin", u])), "{u}");
        }
        for u in ["file:///etc", "/srv/repo.git", "-oProxyCommand=x@h:a", "https://user:token@github.com/a/b", "ext::sh", "https://h/a b", "C:\\r"] {
            assert!(!check_args(&s(&["clone", "--", u, "."])), "{u}");
            assert!(!check_args(&s(&["remote", "add", "origin", u])), "{u}");
        }
        assert!(!check_args(&s(&["remote", "add", "origin", "ext::sh -c x"])));
        assert!(check_args(&s(&["log", "-n", "50", LOG_FORMAT])));
        assert!(!check_args(&s(&["checkout", "main"])));
        assert!(!check_args(&s(&["clean", "-fdx"])));
        assert!(check_args(&s(&["fetch", "origin"])));
        assert!(!check_args(&s(&["fetch", "--upload-pack=x", "origin"])));
        assert!(!check_args(&s(&["fetch", "https://h/a/b"])));
        assert!(!check_args(&s(&["fetch", "origin", "main"])));
        assert!(check_args(&s(&["reset", "--keep", "origin/main"])));
        assert!(!check_args(&s(&["reset", "--hard", "origin/main"])));
        assert!(!check_args(&s(&["reset", "--keep", "HEAD~1"])));
        assert!(!check_args(&s(&["reset", "--keep", "origin/../x"])));
        assert!(!check_args(&s(&["reset", "--keep", "-x/main"])));
    }
}
