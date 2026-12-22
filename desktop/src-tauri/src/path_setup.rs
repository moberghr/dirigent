//! Putting the `bin` of Dirigent's folder (`~/.dirigent/bin`, or `~/.work/bin`; the `dirigent` / `wd` launchers, runtime.rs) on the
//! user's PATH, at the END: an npm-installed `dirigent` that is already there keeps
//! coming first. Best effort throughout — a PATH that can't be edited means
//! typing the launcher's full path, a smaller problem than an app that won't
//! start.
//!
//! Windows: the user's PATH in `HKCU\Environment`, read and written raw so
//! `%SystemRoot%`-style entries stay unexpanded (reading it expanded and writing
//! that back is how installers corrupt a PATH), then a WM_SETTINGCHANGE so new
//! terminals see it. Added at install and on every start, removed on uninstall.
//!
//! macOS / Linux: a marked line in the shell profiles, added on every start.

use std::path::Path;

/// Marks the profile line this app adds.
#[cfg_attr(windows, allow(dead_code))]
pub const PROFILE_MARK: &str = "# added by the work app";

#[cfg_attr(not(windows), allow(dead_code))]
fn same_dir(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_string();
    if cfg!(windows) {
        norm(a).eq_ignore_ascii_case(&norm(b))
    } else {
        norm(a) == norm(b)
    }
}

/// `path` with `dir` appended, or None when it is already there.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn with_entry(path: &str, dir: &str, sep: char) -> Option<String> {
    if path.split(sep).any(|p| same_dir(p, dir)) {
        return None;
    }
    let trimmed = path.trim_end_matches(sep);
    Some(if trimmed.is_empty() { dir.to_string() } else { format!("{trimmed}{sep}{dir}") })
}

/// `path` without any copy of `dir`, or None when it wasn't there.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn without_entry(path: &str, dir: &str, sep: char) -> Option<String> {
    let kept: Vec<&str> = path.split(sep).filter(|p| !same_dir(p, dir)).collect();
    let next = kept.join(&sep.to_string());
    (next != path).then_some(next)
}

/// The name of Dirigent's folder (`.work` or `.dirigent`), from its `bin` folder.
pub fn folder_name(bin: &Path) -> String {
    bin.parent().and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| ".dirigent".into())
}

/// The folder's other name: `.work` for `.dirigent`, and the other way round.
fn other_name(folder: &str) -> &'static str {
    if folder == ".work" {
        ".dirigent"
    } else {
        ".work"
    }
}

/// `path` with `dir` at its end and `old` gone (the same folder under its other name, whose launchers would answer
/// first), or None when it is so already.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn with_entry_for(path: &str, dir: &str, old: &str, sep: char) -> Option<String> {
    let without = without_entry(path, old, sep);
    with_entry(without.as_deref().unwrap_or(path), dir, sep).or(without)
}

fn profile_line(folder: &str) -> String {
    format!("export PATH=\"$PATH:$HOME/{folder}/bin\" {PROFILE_MARK}")
}

/// A profile's text with the PATH line added, or None when it has it. `folder`: Dirigent's folder, by name. The
/// app's own line for the other name is replaced where it stands; one you edited is left alone.
#[cfg_attr(windows, allow(dead_code))]
pub fn with_profile_line(text: &str, folder: &str) -> Option<String> {
    let (now, old) = (profile_line(folder), profile_line(other_name(folder)));
    if text.lines().any(|l| l == old) {
        let has = text.lines().any(|l| l == now);
        let mut next = String::with_capacity(text.len() + 8);
        let mut placed = has;
        for part in text.split_inclusive('\n') {
            let body = part.trim_end_matches(['\n', '\r']);
            if body != old {
                next.push_str(part);
            } else if !placed {
                next.push_str(&now);
                next.push_str(&part[body.len()..]);
                placed = true;
            }
        }
        return Some(next);
    }
    if text.contains(PROFILE_MARK) {
        return None;
    }
    let line = format!("{now}\n");
    Some(if text.is_empty() || text.ends_with('\n') { format!("{text}{line}") } else { format!("{text}\n{line}") })
}

#[cfg(windows)]
mod windows {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::{RegKey, RegValue};

    fn read_path(key: &RegKey) -> (String, winreg::enums::RegType) {
        match key.get_raw_value("Path") {
            Ok(v) => {
                let wide: Vec<u16> = v.bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                let text = String::from_utf16_lossy(&wide).trim_end_matches('\0').to_string();
                (text, v.vtype)
            }
            // None yet: a PATH is REG_EXPAND_SZ, so later %VARS% added to it resolve.
            Err(_) => (String::new(), winreg::enums::RegType::REG_EXPAND_SZ),
        }
    }

    pub fn edit(change: impl Fn(&str) -> Option<String>) -> bool {
        let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags("Environment", KEY_READ | KEY_WRITE) else { return false };
        let (path, vtype) = read_path(&key);
        let Some(next) = change(&path) else { return false };
        let mut bytes: Vec<u8> = next.encode_utf16().chain(std::iter::once(0)).flat_map(|u| u.to_le_bytes()).collect();
        bytes.shrink_to_fit();
        if key.set_raw_value("Path", &RegValue { bytes, vtype }).is_err() {
            return false;
        }
        broadcast();
        true
    }

    /// Tell Explorer (and through it, new terminals) the environment changed.
    fn broadcast() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE};
        let what: Vec<u16> = "Environment".encode_utf16().chain(std::iter::once(0)).collect();
        let mut result = 0usize;
        unsafe {
            SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, what.as_ptr() as isize, SMTO_ABORTIFHUNG, 5000, &mut result);
        }
    }
}

/// Add `bin` to the end of the user's PATH. Returns whether anything changed.
pub fn add(bin: &Path) -> bool {
    let dir = bin.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        let old = bin.parent().and_then(Path::parent).map(|home| home.join(other_name(&folder_name(bin))).join("bin"));
        let old = old.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        windows::edit(|p| if old.is_empty() { with_entry(p, &dir, ';') } else { with_entry_for(p, &dir, &old, ';') })
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        add_to_profiles(&folder_name(bin))
    }
}

/// Take `bin` off the user's PATH (Windows uninstall). Elsewhere the profile
/// line stays: it names a folder, and a PATH entry for a missing one is harmless.
pub fn remove(bin: &Path) -> bool {
    #[cfg(windows)]
    {
        let dir = bin.to_string_lossy().into_owned();
        windows::edit(|p| without_entry(p, &dir, ';'))
    }
    #[cfg(not(windows))]
    {
        let _ = bin;
        false
    }
}

#[cfg(not(windows))]
fn add_to_profiles(folder: &str) -> bool {
    use std::fs;
    let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) else { return false };
    // The shell's own startup files that exist, plus the default one for the platform.
    let default = if cfg!(target_os = "macos") { ".zshrc" } else { ".profile" };
    let mut changed = false;
    for name in [".zshrc", ".bashrc", ".bash_profile", ".profile"] {
        let file = home.join(name);
        if !file.exists() && name != default {
            continue;
        }
        let text = fs::read_to_string(&file).unwrap_or_default();
        if let Some(next) = with_profile_line(&text, folder) {
            changed |= fs::write(&file, next).is_ok();
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appends_once_at_the_end() {
        assert_eq!(with_entry(r"%SystemRoot%\system32;C:\npm", r"C:\Users\d\.work\bin", ';').as_deref(), Some(r"%SystemRoot%\system32;C:\npm;C:\Users\d\.work\bin"));
        assert_eq!(with_entry(r"C:\npm;", r"C:\x", ';').as_deref(), Some(r"C:\npm;C:\x"));
        assert_eq!(with_entry("", r"C:\x", ';').as_deref(), Some(r"C:\x"));
        assert_eq!(with_entry(r"C:\npm;C:\x\", r"C:\x", ';'), None);
    }

    #[test]
    fn removes_every_copy_and_only_it() {
        assert_eq!(without_entry(r"C:\a;C:\x;C:\b;C:\x", r"C:\x", ';').as_deref(), Some(r"C:\a;C:\b"));
        assert_eq!(without_entry(r"C:\a;C:\b", r"C:\x", ';'), None);
    }

    #[test]
    fn profile_line_once() {
        let once = with_profile_line("alias ll='ls -l'", ".work").unwrap();
        assert!(once.starts_with("alias ll='ls -l'\nexport PATH=\"$PATH:$HOME/.work/bin\""));
        assert_eq!(with_profile_line(&once, ".work"), None);
        assert!(with_profile_line("", ".dirigent").unwrap().contains("$HOME/.dirigent/bin"));
        assert!(with_profile_line("", ".work").unwrap().starts_with("export PATH"));
    }

    #[test]
    fn the_line_for_the_other_folder_is_replaced_where_it_stands() {
        let (work, dirigent) = (profile_line(".work"), profile_line(".dirigent"));
        let text = format!("alias a=b\n{work}\nexport EDITOR=vi\n");
        let next = with_profile_line(&text, ".dirigent").unwrap();
        assert_eq!(next, format!("alias a=b\n{dirigent}\nexport EDITOR=vi\n"));
        assert_eq!(with_profile_line(&next, ".dirigent"), None);
        // No newline at the end, or Windows ones: kept as they are.
        assert_eq!(with_profile_line(&work, ".dirigent").as_deref(), Some(dirigent.as_str()));
        assert_eq!(with_profile_line(&format!("{work}\r\nx\r\n"), ".dirigent"), Some(format!("{dirigent}\r\nx\r\n")));
        // Both there: only the old one goes. One you changed stays.
        assert_eq!(with_profile_line(&format!("{work}\n{dirigent}\n"), ".dirigent"), Some(format!("{dirigent}\n")));
        assert_eq!(with_profile_line(&format!("# {work}\n"), ".dirigent"), None);
    }

    #[test]
    fn the_other_folders_path_entry_gives_way() {
        let (new, old) = (r"C:\Users\d\.dirigent\bin", r"C:\Users\d\.work\bin");
        assert_eq!(with_entry_for(&format!(r"C:\npm;{old};C:\b"), new, old, ';'), Some(format!(r"C:\npm;C:\b;{new}")));
        assert_eq!(with_entry_for(&format!("{old};{new}"), new, old, ';').as_deref(), Some(new));
        assert_eq!(with_entry_for(&format!(r"C:\npm;{new}"), new, old, ';'), None);
        assert_eq!(with_entry_for(r"C:\npm", new, old, ';'), Some(format!(r"C:\npm;{new}")));
    }
}
