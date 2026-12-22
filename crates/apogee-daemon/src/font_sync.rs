use apogee_platform::{InstalledFontSource, InstalledFontStatus, probe_recommended_fonts};
use apogee_protocol::{FontInstallSource, FontSyncPhase, FontSyncState, RecommendedFontStatus};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// Download & extraction strategy for a pinned recommended font asset.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontAssetKind {
    DirectFile {
        dest_file_name: &'static str,
    },
    ZipAllowlist {
        entries: &'static [&'static str],
        max_entry_bytes: u64,
        max_total_bytes: u64,
    },
}

/// Verified upstream font catalog specification (SIL OFL-1.1, SHA-256 pinned).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecommendedFontSpec {
    pub id: &'static str,
    pub family: &'static str,
    pub download_mb: u32,
    pub official_url: &'static str,
    pub expected_bytes: u64,
    pub max_download_bytes: u64,
    pub sha256_hex: &'static str,
    pub asset: FontAssetKind,
}

/// Curated weights extracted selectively from `MapleMono-NF-CN-unhinted.zip`.
pub const MAPLE_MONO_ALLOWLIST: &[&str] = &[
    "MapleMono-NF-CN-Regular.ttf",
    "MapleMono-NF-CN-Italic.ttf",
    "MapleMono-NF-CN-Medium.ttf",
    "MapleMono-NF-CN-Bold.ttf",
];

/// Pinned verified official upstream catalog (zero GPL, zero unverified URLs).
pub const RECOMMENDED_FONT_SPECS: &[RecommendedFontSpec] = &[
    RecommendedFontSpec {
        id: "maple-mono-nf-cn",
        family: "Maple Mono NF CN",
        download_mb: 152,
        official_url: "https://github.com/subframe7536/maple-font/releases/download/v7.9/MapleMono-NF-CN-unhinted.zip",
        expected_bytes: 158_916_064,
        max_download_bytes: 170 * 1024 * 1024,
        sha256_hex: "ab88522932cf4015dffeaef6dedc59a22a5fefecdcc6e583d9fcd997da5b7cac",
        asset: FontAssetKind::ZipAllowlist {
            entries: MAPLE_MONO_ALLOWLIST,
            max_entry_bytes: 25 * 1024 * 1024,
            max_total_bytes: 100 * 1024 * 1024,
        },
    },
    RecommendedFontSpec {
        id: "noto-sans-sc",
        family: "Noto Sans SC",
        download_mb: 17,
        official_url: "https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/Variable/TTF/Subset/NotoSansSC-VF.ttf",
        expected_bytes: 17_773_132,
        max_download_bytes: 20 * 1024 * 1024,
        sha256_hex: "d68bafcb48a2707749396aa12bbbd833cb70401f3a9a689fd2902c7e0d295964",
        asset: FontAssetKind::DirectFile {
            dest_file_name: "NotoSansSC-VF.ttf",
        },
    },
];

/// Options controlling explicit on-demand missing font synchronization.
#[derive(Debug, Clone, Default)]
pub struct SyncOptions {
    pub mirror: Option<String>,
    pub force: bool,
}

const MAX_REDIRECT_HOPS: usize = 5;
const STREAM_BUF_BYTES: usize = 64 * 1024;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(200);
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

pub fn convert_font_source(src: InstalledFontSource) -> FontInstallSource {
    match src {
        InstalledFontSource::System => FontInstallSource::System,
        InstalledFontSource::LocalDir => FontInstallSource::LocalDir,
        InstalledFontSource::NotNeeded => FontInstallSource::NotNeeded,
        InstalledFontSource::Missing => FontInstallSource::Missing,
    }
}

pub fn convert_font_status(status: InstalledFontStatus) -> RecommendedFontStatus {
    RecommendedFontStatus {
        id: status.id,
        family: status.family,
        source: convert_font_source(status.source),
        download_mb: status.download_mb,
    }
}

/// Zero-network, zero-subprocess probe converted into protocol `RecommendedFontStatus` items.
pub fn probe_recommended_fonts_protocol(local_fonts_dir: &Path) -> Vec<RecommendedFontStatus> {
    probe_recommended_fonts(local_fonts_dir)
        .into_iter()
        .map(convert_font_status)
        .collect()
}

fn is_disallowed_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || o[0] == 0
        || (o[0] == 100 && (o[1] & 0xc0) == 64) // CGNAT 100.64.0.0/10
        || (o[0] == 192 && o[1] == 0 && o[2] == 0) // IETF protocol assignments
        || (o[0] == 192 && o[1] == 0 && o[2] == 2) // TEST-NET-1
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19)) // Benchmarking
        || (o[0] == 198 && o[1] == 51 && o[2] == 100) // TEST-NET-2
        || (o[0] == 203 && o[1] == 0 && o[2] == 113) // TEST-NET-3
        || o[0] >= 240
}

fn is_disallowed_ipv6(ip: Ipv6Addr) -> bool {
    let segs = ip.segments();
    if let Some(v4) = ip.to_ipv4_mapped()
        && is_disallowed_ipv4(v4)
    {
        return true;
    }
    // Deprecated IPv4-compatible IPv6 (::w.x.y.z)
    if segs[0..6] == [0, 0, 0, 0, 0, 0] && (segs[6] != 0 || segs[7] > 1) {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        if is_disallowed_ipv4(v4) {
            return true;
        }
    }
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (segs[0] & 0xfe00) == 0xfc00 // fc00::/7 unique local
        || (segs[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
        || (segs[0] & 0xffc0) == 0xfec0 // fec0::/10 deprecated site-local
}

fn looks_like_obfuscated_ip(host: &str) -> bool {
    if host.is_empty() {
        return true;
    }
    // Reject single-number decimal/hex/octal IPs (e.g. 2130706433, 0x7f000001) and dotted
    // all-numeric/hex/octal forms (e.g. 127.1, 0177.0.0.1, 0x7f.0.0.1) that bypass standard parse.
    host.split('.').all(|label| {
        if label.is_empty() {
            return true;
        }
        if let Some(hex_part) = label.strip_prefix("0x").or_else(|| label.strip_prefix("0X")) {
            !hex_part.is_empty() && hex_part.bytes().all(|b| b.is_ascii_hexdigit())
        } else {
            label.bytes().all(|b| b.is_ascii_digit())
        }
    })
}

fn validate_https_url_inner(raw: &str, allow_query: bool) -> Result<String, String> {
    if raw.is_empty() {
        return Err("URL must not be empty".to_string());
    }
    if raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("URL must not contain whitespace or control characters".to_string());
    }
    if raw.contains('#') {
        return Err("URL must not contain fragment '#'".to_string());
    }
    if !allow_query && raw.contains('?') {
        return Err("URL must not contain query parameters '?'".to_string());
    }
    if raw.contains('\\') {
        return Err("URL must not contain backslashes".to_string());
    }
    let Some(rest) = raw.strip_prefix("https://") else {
        return Err("only strict https:// URLs are permitted".to_string());
    };

    let authority_end = rest
        .find(['/', '?'])
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err("URL is missing host".to_string());
    }
    if authority.contains('@') {
        return Err("URL credentials ('user:pass@') are forbidden".to_string());
    }

    let (host, port_opt) = if let Some(after_open) = authority.strip_prefix('[') {
        let Some(close_idx) = after_open.find(']') else {
            return Err("malformed IPv6 host literal".to_string());
        };
        let ipv6_str = &after_open[..close_idx];
        let trailing = &after_open[close_idx + 1..];
        let port = if trailing.is_empty() {
            None
        } else if let Some(p_str) = trailing.strip_prefix(':') {
            Some(p_str)
        } else {
            return Err("invalid characters after IPv6 host literal".to_string());
        };
        let ip: Ipv6Addr = ipv6_str
            .parse()
            .map_err(|_| "invalid IPv6 host address".to_string())?;
        if is_disallowed_ipv6(ip) {
            return Err(format!("disallowed private/loopback IPv6 host '{ipv6_str}'"));
        }
        (ipv6_str, port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) => (h, Some(p)),
            None => (authority, None),
        }
    };

    if let Some(p_str) = port_opt {
        if p_str.is_empty() || !p_str.bytes().all(|b| b.is_ascii_digit()) {
            return Err("invalid port in URL".to_string());
        }
        let port: u16 = p_str
            .parse()
            .map_err(|_| "port out of range".to_string())?;
        if port == 0 {
            return Err("port 0 is forbidden".to_string());
        }
    }

    if !authority.starts_with('[') {
        if host.is_empty() || host.contains(':') {
            return Err("invalid host in URL".to_string());
        }
        let lower_host = host.to_ascii_lowercase();
        let trimmed_host = lower_host.trim_end_matches('.');
        if trimmed_host.is_empty()
            || trimmed_host.starts_with('.')
            || trimmed_host.contains("..")
            || !trimmed_host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        {
            return Err(format!("invalid hostname '{host}'"));
        }
        if trimmed_host == "localhost"
            || trimmed_host.ends_with(".localhost")
            || trimmed_host.ends_with(".local")
            || trimmed_host.ends_with(".internal")
        {
            return Err(format!("loopback/local hostname '{host}' is forbidden"));
        }

        if let Ok(ipv4) = trimmed_host.parse::<Ipv4Addr>() {
            if is_disallowed_ipv4(ipv4) {
                return Err(format!("disallowed private/loopback IPv4 host '{host}'"));
            }
        } else if looks_like_obfuscated_ip(trimmed_host) {
            return Err(format!("disallowed numeric/obfuscated host '{host}'"));
        }
    }

    Ok(raw.to_string())
}

/// Validate `official_url` and optional `mirror` (or `APOGEE_FONT_MIRROR` env var when `mirror` is
/// `None`) and return the final strict `https://` download URL.
///
/// Rejects:
/// - non-`https://` schemes (`http://`, `file://`, etc.)
/// - credentials (`user:pass@`)
/// - loopback, private, link-local, unspecified, or obfuscated numeric IP hosts
/// - whitespace, control characters, backslashes, query (`?`), and fragment (`#`) injection
pub fn validate_and_resolve_download_url(
    official_url: &str,
    mirror: Option<&str>,
) -> Result<String, String> {
    let validated_official = validate_https_url_inner(official_url, false)?;
    if validated_official.contains('@') {
        return Err("URL credentials are forbidden".to_string());
    }

    let effective_mirror: Option<String> = match mirror {
        Some("") => None,
        Some(m) => Some(m.to_string()),
        None => std::env::var("APOGEE_FONT_MIRROR")
            .ok()
            .filter(|v| !v.is_empty()),
    };

    let Some(mirror_raw) = effective_mirror else {
        return Ok(validated_official);
    };

    let validated_mirror = validate_https_url_inner(&mirror_raw, false)?;
    if validated_mirror.contains('@') {
        return Err("mirror URL credentials are forbidden".to_string());
    }
    let prefix = validated_mirror.trim_end_matches('/');
    let resolved = format!("{prefix}/{validated_official}");
    validate_https_url_inner(&resolved, false)
}

fn validate_redirect_url(redirect_url: &str) -> Result<String, String> {
    validate_https_url_inner(redirect_url, true)
}

/// Constant-time SHA-256 digest verification against an expected 64-character hex string.
pub fn verify_sha256_hex(actual_digest: &[u8], expected_hex: &str) -> bool {
    if actual_digest.len() != 32 || expected_hex.len() != 64 {
        return false;
    }
    if !expected_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let Ok(expected_bytes) = hex::decode(expected_hex) else {
        return false;
    };
    if expected_bytes.len() != 32 {
        return false;
    }
    let mut diff: u8 = 0;
    for (a, b) in actual_digest.iter().zip(expected_bytes.iter()) {
        diff |= a ^ b;
    }
    std::hint::black_box(diff) == 0
}

fn is_safe_flat_filename(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.ends_with('.')
        && !name.ends_with(' ')
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.contains(':')
        && !name.bytes().any(|b| b < 0x20 || b == 0x7f)
}

fn unique_temp_path(dest_dir: &Path, label: &str) -> PathBuf {
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let safe_label: String = label
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    dest_dir.join(format!(
        ".apogee-font-{safe_label}-{}-{seq}.tmp",
        std::process::id()
    ))
}

fn atomic_replace_file(src_tmp: &Path, dst: &Path) -> io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        if dst.exists() {
            let _ = fs::remove_file(dst);
        }
    }
    fs::rename(src_tmp, dst)
}

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

const ZIP_EOCD_SIG: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];
const ZIP64_LOCATOR_SIG: [u8; 4] = [0x50, 0x4b, 0x06, 0x07];
const ZIP64_EOCD_SIG: [u8; 4] = [0x50, 0x4b, 0x06, 0x06];
const ZIP_CDH_SIG: [u8; 4] = [0x50, 0x4b, 0x01, 0x02];
const MAX_ZIP_CD_ENTRIES: u64 = 65_536;

/// Scan the ZIP Central Directory directly to detect duplicate entry names that `zip` v9's
/// `ZipArchive::new` silently collapses into its internal name map.
fn verify_no_duplicate_zip_cd_entries(
    file: &mut File,
    parsed_archive_len: usize,
) -> Result<(), String> {
    let file_len = file
        .seek(SeekFrom::End(0))
        .map_err(|e| format!("failed seeking zip archive: {e}"))?;
    if file_len < 22 {
        return Err("zip archive is truncated".to_string());
    }

    let tail_len = file_len.min(22 + 65_535) as usize;
    let tail_start = file_len - tail_len as u64;
    file.seek(SeekFrom::Start(tail_start))
        .map_err(|e| format!("failed seeking zip EOCD: {e}"))?;
    let mut tail = vec![0u8; tail_len];
    file.read_exact(&mut tail)
        .map_err(|e| format!("failed reading zip EOCD: {e}"))?;

    let mut eocd_rel: Option<usize> = None;
    for pos in (0..=tail_len - 22).rev() {
        if tail[pos..pos + 4] == ZIP_EOCD_SIG {
            let comment_len = u16::from_le_bytes([tail[pos + 20], tail[pos + 21]]) as usize;
            if pos + 22 + comment_len == tail_len {
                eocd_rel = Some(pos);
                break;
            }
        }
    }
    let eocd_pos = eocd_rel.ok_or_else(|| "zip archive missing End of Central Directory".to_string())?;
    let eocd = &tail[eocd_pos..eocd_pos + 22];

    let mut total_entries = u16::from_le_bytes([eocd[10], eocd[11]]) as u64;
    let mut cd_size = u32::from_le_bytes([eocd[12], eocd[13], eocd[14], eocd[15]]) as u64;
    let mut cd_offset = u32::from_le_bytes([eocd[16], eocd[17], eocd[18], eocd[19]]) as u64;

    if (total_entries == 0xFFFF || cd_size == 0xFFFF_FFFF || cd_offset == 0xFFFF_FFFF)
        && eocd_pos >= 20
        && tail[eocd_pos - 20..eocd_pos - 16] == ZIP64_LOCATOR_SIG
    {
        let loc = &tail[eocd_pos - 20..eocd_pos];
        let z64_offset = u64::from_le_bytes([
            loc[8], loc[9], loc[10], loc[11], loc[12], loc[13], loc[14], loc[15],
        ]);
        file.seek(SeekFrom::Start(z64_offset))
            .map_err(|e| format!("failed seeking ZIP64 EOCD: {e}"))?;
        let mut z64 = [0u8; 56];
        file.read_exact(&mut z64)
            .map_err(|e| format!("failed reading ZIP64 EOCD: {e}"))?;
        if z64[0..4] != ZIP64_EOCD_SIG {
            return Err("invalid ZIP64 End of Central Directory signature".to_string());
        }
        total_entries = u64::from_le_bytes(z64[32..40].try_into().unwrap());
        cd_size = u64::from_le_bytes(z64[40..48].try_into().unwrap());
        cd_offset = u64::from_le_bytes(z64[48..56].try_into().unwrap());
    }

    if total_entries > MAX_ZIP_CD_ENTRIES {
        return Err(format!(
            "zip archive has too many central directory entries ({total_entries})"
        ));
    }
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| "zip central directory bounds overflow".to_string())?;
    if cd_end > file_len {
        return Err("zip central directory extends past end of file".to_string());
    }

    file.seek(SeekFrom::Start(cd_offset))
        .map_err(|e| format!("failed seeking zip central directory: {e}"))?;

    let mut seen_names: HashSet<Vec<u8>> = HashSet::with_capacity(total_entries as usize);
    let mut cursor = cd_offset;

    for idx in 0..total_entries {
        if cursor.saturating_add(46) > cd_end {
            return Err(format!("truncated central directory header at entry #{idx}"));
        }
        let mut hdr = [0u8; 46];
        file.read_exact(&mut hdr)
            .map_err(|e| format!("failed reading central directory header #{idx}: {e}"))?;
        if hdr[0..4] != ZIP_CDH_SIG {
            return Err(format!("invalid central directory signature at entry #{idx}"));
        }
        let name_len = u16::from_le_bytes([hdr[28], hdr[29]]) as usize;
        let extra_len = u16::from_le_bytes([hdr[30], hdr[31]]) as usize;
        let comment_len = u16::from_le_bytes([hdr[32], hdr[33]]) as usize;

        let entry_total = 46u64
            .saturating_add(name_len as u64)
            .saturating_add(extra_len as u64)
            .saturating_add(comment_len as u64);
        if cursor.saturating_add(entry_total) > cd_end {
            return Err(format!("central directory entry #{idx} overflows directory size"));
        }

        let mut name_bytes = vec![0u8; name_len];
        file.read_exact(&mut name_bytes)
            .map_err(|e| format!("failed reading central directory entry name #{idx}: {e}"))?;

        if !seen_names.insert(name_bytes.clone()) {
            let lossy = String::from_utf8_lossy(&name_bytes);
            return Err(format!(
                "zip archive contains duplicate central directory entry '{lossy}'"
            ));
        }

        let skip = (extra_len + comment_len) as i64;
        if skip > 0 {
            file.seek(SeekFrom::Current(skip))
                .map_err(|e| format!("failed skipping central directory tail #{idx}: {e}"))?;
        }
        cursor += entry_total;
    }

    if total_entries != parsed_archive_len as u64 {
        return Err(format!(
            "zip central directory entry count ({total_entries}) disagrees with parsed archive count ({parsed_archive_len})"
        ));
    }

    Ok(())
}

/// Hardened selective ZIP extractor for allowlisted flat font filenames.
///
/// Enforces:
/// - Every archive entry is checked for path separators (`/`, `\`), `..`, `:`, control chars, and symlinks.
/// - Only exact allowlisted basenames are extracted, rejecting duplicates and missing allowlisted files.
/// - Per-entry uncompressed limit (`Read::take(max_entry_bytes + 1)`) and total extracted byte limit.
/// - Atomic transactional staging (`temp + sync_all + rename`) with unconditional temp cleanup on any error.
pub fn extract_allowlisted_zip_entries(
    zip_path: &Path,
    dest_dir: &Path,
    allowlist: &[&str],
    max_entry_bytes: u64,
    max_total_bytes: u64,
) -> Result<Vec<String>, String> {
    if allowlist.is_empty() {
        return Err("allowlist must not be empty".to_string());
    }
    let mut allow_set: HashSet<&str> = HashSet::with_capacity(allowlist.len());
    for &item in allowlist {
        if !is_safe_flat_filename(item) {
            return Err(format!("unsafe allowlist entry '{item}'"));
        }
        if !allow_set.insert(item) {
            return Err(format!("duplicate allowlist entry '{item}'"));
        }
    }

    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("failed to create fonts directory: {e}"))?;

    let zip_file = File::open(zip_path)
        .map_err(|e| format!("failed to open zip archive: {e}"))?;
    let mut archive = zip::ZipArchive::new(zip_file)
        .map_err(|e| format!("invalid zip archive: {e}"))?;
    {
        let mut cd_check_file = File::open(zip_path)
            .map_err(|e| format!("failed to reopen zip archive for central directory check: {e}"))?;
        verify_no_duplicate_zip_cd_entries(&mut cd_check_file, archive.len())?;
    }

    let mut staged: Vec<(String, TempFileGuard)> = Vec::with_capacity(allowlist.len());
    let mut extracted_set: HashSet<String> = HashSet::with_capacity(allowlist.len());
    let mut total_extracted: u64 = 0;

    for idx in 0..archive.len() {
        let entry = archive
            .by_index(idx)
            .map_err(|e| format!("failed reading zip entry #{idx}: {e}"))?;

        let raw_name = entry
            .name()
            .map_err(|e| format!("zip entry #{idx} has invalid filename: {e}"))?
            .into_owned();
        if !is_safe_flat_filename(&raw_name) {
            return Err(format!("zip archive contains unsafe entry path '{raw_name}'"));
        }
        let is_unix_symlink = entry
            .unix_mode()
            .is_some_and(|mode| (mode & 0o170000) == 0o120000);
        if entry.is_symlink() || is_unix_symlink {
            return Err(format!("zip archive contains forbidden symlink '{raw_name}'"));
        }
        if entry.is_dir() {
            continue;
        }
        if !allow_set.contains(raw_name.as_str()) {
            continue;
        }
        if !extracted_set.insert(raw_name.clone()) {
            return Err(format!("zip archive contains duplicate entry '{raw_name}'"));
        }

        let tmp_path = unique_temp_path(dest_dir, &raw_name);
        let guard = TempFileGuard::new(tmp_path.clone());
        let mut out_file = File::create(&tmp_path)
            .map_err(|e| format!("failed creating temp file for '{raw_name}': {e}"))?;

        let mut limited = entry.take(max_entry_bytes.saturating_add(1));
        let mut buf = [0u8; STREAM_BUF_BYTES];
        let mut entry_written: u64 = 0;
        loop {
            let n = limited
                .read(&mut buf)
                .map_err(|e| format!("failed decompressing '{raw_name}': {e}"))?;
            if n == 0 {
                break;
            }
            entry_written = entry_written.saturating_add(n as u64);
            if entry_written > max_entry_bytes {
                return Err(format!(
                    "zip entry '{raw_name}' exceeds per-entry cap ({max_entry_bytes} bytes)"
                ));
            }
            total_extracted = total_extracted.saturating_add(n as u64);
            if total_extracted > max_total_bytes {
                return Err(format!(
                    "zip archive exceeds total extracted cap ({max_total_bytes} bytes)"
                ));
            }
            out_file
                .write_all(&buf[..n])
                .map_err(|e| format!("failed writing temp file for '{raw_name}': {e}"))?;
        }
        out_file
            .sync_all()
            .map_err(|e| format!("failed syncing temp file for '{raw_name}': {e}"))?;
        drop(out_file);

        staged.push((raw_name, guard));
    }

    // Verify all allowlisted entries were found before committing any file.
    for &required in allowlist {
        if !extracted_set.contains(required) {
            return Err(format!("zip archive missing required entry '{required}'"));
        }
    }

    // Commit staged files atomically into dest_dir.
    for (name, guard) in &mut staged {
        let final_path = dest_dir.join(name.as_str());
        atomic_replace_file(&guard.path, &final_path)
            .map_err(|e| format!("failed installing '{name}': {e}"))?;
        guard.disarm();
    }

    Ok(allowlist.iter().map(|s| (*s).to_string()).collect())
}

fn build_https_agent() -> ureq::Agent {
    let tls = ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::NativeTls)
        .build();
    let mut builder = ureq::Agent::config_builder()
        .tls_config(tls)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)));
    if let Some(proxy) = ureq::Proxy::try_from_env() {
        builder = builder.proxy(Some(proxy));
    }
    ureq::Agent::new_with_config(builder.build())
}

fn open_verified_https_stream(
    agent: &ureq::Agent,
    initial_url: &str,
) -> Result<ureq::http::Response<ureq::Body>, String> {
    let mut current_url = initial_url.to_string();
    for hop in 0..=MAX_REDIRECT_HOPS {
        let resp = agent
            .get(&current_url)
            .header("User-Agent", concat!("apogee-daemon/", env!("CARGO_PKG_VERSION")))
            .call()
            .map_err(|e| format!("HTTPS request failed: {e}"))?;

        let status = resp.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if hop == MAX_REDIRECT_HOPS {
                return Err(format!("exceeded maximum redirect hops ({MAX_REDIRECT_HOPS})"));
            }
            let location = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| format!("HTTP {status} redirect missing Location header"))?;
            current_url = validate_redirect_url(location)
                .map_err(|e| format!("blocked unsafe redirect target: {e}"))?;
            continue;
        }

        if status != 200 {
            return Err(format!("unexpected HTTP status {status}"));
        }
        return Ok(resp);
    }
    Err("redirect loop terminated unexpectedly".to_string())
}

/// Explicitly download, SHA-256 verify, and atomically install any missing recommended fonts
/// into `fonts_dir`.
///
/// Never runs automatically; skips fonts already satisfied via `System`, `LocalDir`, or
/// `NotNeeded` (unless `options.force` is set, which still skips `NotNeeded`).
/// If nothing is missing, emits `FontSyncPhase::Completed` immediately with zero network I/O.
pub fn sync_missing_fonts<F>(
    fonts_dir: &Path,
    options: SyncOptions,
    mut on_progress: F,
) -> Result<FontSyncState, String>
where
    F: FnMut(FontSyncState),
{
    let initial_statuses = probe_recommended_fonts_protocol(fonts_dir);
    let pending: Vec<&RecommendedFontSpec> = RECOMMENDED_FONT_SPECS
        .iter()
        .filter(|spec| {
            let status = initial_statuses
                .iter()
                .find(|s| s.id == spec.id)
                .map(|s| s.source)
                .unwrap_or(FontInstallSource::Missing);
            match status {
                FontInstallSource::NotNeeded => false,
                FontInstallSource::Missing => true,
                FontInstallSource::System | FontInstallSource::LocalDir => options.force,
            }
        })
        .collect();

    if pending.is_empty() {
        let done = FontSyncState {
            phase: FontSyncPhase::Completed,
            active_font_id: None,
            bytes_downloaded: 0,
            bytes_total: 0,
            error: None,
            fonts: initial_statuses,
        };
        on_progress(done.clone());
        return Ok(done);
    }

    if let Err(e) = fs::create_dir_all(fonts_dir) {
        let msg = format!("failed to create fonts directory: {e}");
        let failed = FontSyncState {
            phase: FontSyncPhase::Failed,
            active_font_id: None,
            bytes_downloaded: 0,
            bytes_total: 0,
            error: Some(msg.clone()),
            fonts: initial_statuses,
        };
        on_progress(failed);
        return Err(msg);
    }

    let bytes_total: u64 = pending.iter().map(|s| s.expected_bytes).sum();
    let mut cumulative_downloaded: u64 = 0;
    let mut current_statuses = initial_statuses;
    let agent = build_https_agent();

    for spec in pending {
        let resolved_url =
            match validate_and_resolve_download_url(spec.official_url, options.mirror.as_deref()) {
                Ok(u) => u,
                Err(err) => {
                    let msg = format!("invalid download URL for '{}': {err}", spec.id);
                    on_progress(FontSyncState {
                        phase: FontSyncPhase::Failed,
                        active_font_id: Some(spec.id.to_string()),
                        bytes_downloaded: cumulative_downloaded,
                        bytes_total,
                        error: Some(msg.clone()),
                        fonts: current_statuses,
                    });
                    return Err(msg);
                }
            };

        on_progress(FontSyncState {
            phase: FontSyncPhase::Downloading,
            active_font_id: Some(spec.id.to_string()),
            bytes_downloaded: cumulative_downloaded,
            bytes_total,
            error: None,
            fonts: current_statuses.clone(),
        });

        let tmp_path = unique_temp_path(fonts_dir, spec.id);
        let mut tmp_guard = TempFileGuard::new(tmp_path.clone());

        let download_result: Result<(u64, Vec<u8>), String> = (|| {
            let mut resp = open_verified_https_stream(&agent, &resolved_url)?;
            let mut reader = resp.body_mut().as_reader();
            let mut tmp_file = File::create(&tmp_path)
                .map_err(|e| format!("failed creating temp download file: {e}"))?;

            let mut hasher = Sha256::new();
            let mut buf = [0u8; STREAM_BUF_BYTES];
            let mut file_bytes: u64 = 0;
            let mut last_emit = Instant::now();

            loop {
                let n = reader
                    .read(&mut buf)
                    .map_err(|e| format!("download stream error: {e}"))?;
                if n == 0 {
                    break;
                }
                file_bytes = file_bytes.saturating_add(n as u64);
                if file_bytes > spec.max_download_bytes {
                    return Err(format!(
                        "download for '{}' exceeded hard byte cap ({} bytes)",
                        spec.id, spec.max_download_bytes
                    ));
                }
                hasher.update(&buf[..n]);
                tmp_file
                    .write_all(&buf[..n])
                    .map_err(|e| format!("failed writing temp download file: {e}"))?;

                if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                    last_emit = Instant::now();
                    on_progress(FontSyncState {
                        phase: FontSyncPhase::Downloading,
                        active_font_id: Some(spec.id.to_string()),
                        bytes_downloaded: cumulative_downloaded.saturating_add(file_bytes),
                        bytes_total,
                        error: None,
                        fonts: current_statuses.clone(),
                    });
                }
            }
            tmp_file
                .sync_all()
                .map_err(|e| format!("failed syncing temp download file: {e}"))?;
            Ok((file_bytes, hasher.finalize().to_vec()))
        })();

        let (file_bytes, digest) = match download_result {
            Ok(pair) => pair,
            Err(err) => {
                drop(tmp_guard);
                on_progress(FontSyncState {
                    phase: FontSyncPhase::Failed,
                    active_font_id: Some(spec.id.to_string()),
                    bytes_downloaded: cumulative_downloaded,
                    bytes_total,
                    error: Some(err.clone()),
                    fonts: current_statuses,
                });
                return Err(err);
            }
        };

        cumulative_downloaded = cumulative_downloaded.saturating_add(file_bytes);

        on_progress(FontSyncState {
            phase: FontSyncPhase::Verifying,
            active_font_id: Some(spec.id.to_string()),
            bytes_downloaded: cumulative_downloaded,
            bytes_total,
            error: None,
            fonts: current_statuses.clone(),
        });

        if file_bytes != spec.expected_bytes || !verify_sha256_hex(&digest, spec.sha256_hex) {
            drop(tmp_guard);
            let msg = format!(
                "SHA-256 verification failed for '{}' (got {} bytes, expected {} bytes)",
                spec.id, file_bytes, spec.expected_bytes
            );
            on_progress(FontSyncState {
                phase: FontSyncPhase::Failed,
                active_font_id: Some(spec.id.to_string()),
                bytes_downloaded: cumulative_downloaded,
                bytes_total,
                error: Some(msg.clone()),
                fonts: current_statuses,
            });
            return Err(msg);
        }

        match spec.asset {
            FontAssetKind::DirectFile { dest_file_name } => {
                let final_path = fonts_dir.join(dest_file_name);
                if let Err(e) = atomic_replace_file(&tmp_guard.path, &final_path) {
                    drop(tmp_guard);
                    let msg = format!("failed installing '{}': {e}", dest_file_name);
                    on_progress(FontSyncState {
                        phase: FontSyncPhase::Failed,
                        active_font_id: Some(spec.id.to_string()),
                        bytes_downloaded: cumulative_downloaded,
                        bytes_total,
                        error: Some(msg.clone()),
                        fonts: current_statuses,
                    });
                    return Err(msg);
                }
                tmp_guard.disarm();
            }
            FontAssetKind::ZipAllowlist {
                entries,
                max_entry_bytes,
                max_total_bytes,
            } => {
                on_progress(FontSyncState {
                    phase: FontSyncPhase::Extracting,
                    active_font_id: Some(spec.id.to_string()),
                    bytes_downloaded: cumulative_downloaded,
                    bytes_total,
                    error: None,
                    fonts: current_statuses.clone(),
                });
                if let Err(err) = extract_allowlisted_zip_entries(
                    &tmp_guard.path,
                    fonts_dir,
                    entries,
                    max_entry_bytes,
                    max_total_bytes,
                ) {
                    drop(tmp_guard);
                    on_progress(FontSyncState {
                        phase: FontSyncPhase::Failed,
                        active_font_id: Some(spec.id.to_string()),
                        bytes_downloaded: cumulative_downloaded,
                        bytes_total,
                        error: Some(err.clone()),
                        fonts: current_statuses,
                    });
                    return Err(err);
                }
                // Explicitly remove downloaded zip temp file after successful extraction.
                drop(tmp_guard);
            }
        }

        current_statuses = probe_recommended_fonts_protocol(fonts_dir);
    }

    let final_statuses = probe_recommended_fonts_protocol(fonts_dir);
    let done = FontSyncState {
        phase: FontSyncPhase::Completed,
        active_font_id: None,
        bytes_downloaded: cumulative_downloaded,
        bytes_total,
        error: None,
        fonts: final_statuses,
    };
    on_progress(done.clone());
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::write::SimpleFileOptions;

    #[test]
    fn url_validation_rejects_unsafe_inputs_and_resolves_mirrors() {
        let official = RECOMMENDED_FONT_SPECS[1].official_url;
        assert_eq!(
            validate_and_resolve_download_url(official, Some("")).unwrap(),
            official
        );
        assert_eq!(
            validate_and_resolve_download_url(official, Some("https://mirror.example.com/")).unwrap(),
            format!("https://mirror.example.com/{official}")
        );

        for bad in [
            "http://example.com/file.ttf",
            "file:///etc/passwd",
            "https://user:pass@example.com/file.ttf",
            "https://localhost/file.ttf",
            "https://127.0.0.1/file.ttf",
            "https://[::1]/file.ttf",
            "https://0.0.0.0/file.ttf",
            "https://10.0.0.1/file.ttf",
            "https://169.254.169.254/latest/meta-data",
            "https://172.16.0.1/file.ttf",
            "https://192.168.1.1/file.ttf",
            "https://[::ffff:127.0.0.1]/file.ttf",
            "https://example.com/file.ttf?foo=bar",
            "https://example.com/file.ttf#frag",
            "https://example.com/file .ttf",
            "https://example.com/\nfile.ttf",
        ] {
            assert!(
                validate_and_resolve_download_url(bad, Some("")).is_err(),
                "expected rejection for official_url={bad}"
            );
            assert!(
                validate_and_resolve_download_url(official, Some(bad)).is_err(),
                "expected rejection for mirror={bad}"
            );
        }
    }

    #[test]
    fn sha256_verification_is_exact_and_case_insensitive() {
        let digest = Sha256::digest(b"apogee-font-sync");
        let hex_lower = hex::encode(digest);
        let hex_upper = hex_lower.to_ascii_uppercase();
        assert!(verify_sha256_hex(&digest, &hex_lower));
        assert!(verify_sha256_hex(&digest, &hex_upper));
        assert!(!verify_sha256_hex(&digest[..31], &hex_lower));
        assert!(!verify_sha256_hex(&digest, &hex_lower[..62]));
        let mut wrong = digest.to_vec();
        wrong[0] ^= 0x01;
        assert!(!verify_sha256_hex(&wrong, &hex_lower));
    }

    #[test]
    fn zip_extraction_enforces_allowlist_traversal_caps_and_atomicity() {
        let base = std::env::temp_dir().join(format!(
            "apogee-font-zip-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        // 1. Valid zip extracts only allowlisted entries
        let good_zip = base.join("good.zip");
        {
            let f = File::create(&good_zip).unwrap();
            let mut w = zip::ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            w.start_file("MapleMono-NF-CN-Regular.ttf", opts).unwrap();
            w.write_all(b"regular-bytes").unwrap();
            w.start_file("LICENSE.txt", opts).unwrap();
            w.write_all(b"OFL").unwrap();
            w.finish().unwrap();
        }
        let dest = base.join("out");
        let extracted = extract_allowlisted_zip_entries(
            &good_zip,
            &dest,
            &["MapleMono-NF-CN-Regular.ttf"],
            1024,
            2048,
        )
        .unwrap();
        assert_eq!(extracted, vec!["MapleMono-NF-CN-Regular.ttf"]);
        assert!(dest.join("MapleMono-NF-CN-Regular.ttf").is_file());
        assert!(!dest.join("LICENSE.txt").exists());

        // 2. Oversized entry rejected with zero leftover temp files
        let big_dest = base.join("out_big");
        let err = extract_allowlisted_zip_entries(
            &good_zip,
            &big_dest,
            &["MapleMono-NF-CN-Regular.ttf"],
            4,
            1024,
        )
        .unwrap_err();
        assert!(err.contains("per-entry cap"), "unexpected err: {err}");
        assert_eq!(fs::read_dir(&big_dest).unwrap().count(), 0);

        // 3. Traversal entry rejected
        let evil_zip = base.join("evil.zip");
        {
            let f = File::create(&evil_zip).unwrap();
            let mut w = zip::ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            w.start_file("../escape.ttf", opts).unwrap();
            w.write_all(b"evil").unwrap();
            w.finish().unwrap();
        }
        let evil_dest = base.join("out_evil");
        assert!(
            extract_allowlisted_zip_entries(
                &evil_zip,
                &evil_dest,
                &["MapleMono-NF-CN-Regular.ttf"],
                1024,
                2048,
            )
            .is_err()
        );

        let _ = fs::remove_dir_all(&base);
    }
}
