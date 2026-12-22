use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use apogee_daemon::font_sync::{
    RECOMMENDED_FONT_SPECS, convert_font_source, convert_font_status,
    extract_allowlisted_zip_entries, validate_and_resolve_download_url, verify_sha256_hex,
};
use apogee_platform::{InstalledFontSource, InstalledFontStatus};
use apogee_protocol::FontInstallSource;
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let id = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "apogee-daemon-font-sync-adv-{}-{}-{}",
            label,
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn build_zip(zip_path: &Path, entries: &[(&str, &[u8], CompressionMethod)]) {
    let file = File::create(zip_path).expect("create zip file");
    let mut writer = ZipWriter::new(file);
    for (name, content, method) in entries {
        let opts = SimpleFileOptions::default().compression_method(*method);
        writer
            .start_file(*name, opts)
            .unwrap_or_else(|e| panic!("start zip entry `{name}`: {e}"));
        writer
            .write_all(content)
            .unwrap_or_else(|e| panic!("write zip entry `{name}`: {e}"));
    }
    writer.finish().expect("finish zip archive");
}

/// Builds a standards-compliant raw ZIP archive containing duplicate entries with the exact
/// same filename (bypassing `ZipWriter`'s duplicate guard by patching a same-length placeholder
/// in both the Local File Header and Central Directory Header; ZIP CRCs only cover file data).
fn build_duplicate_entry_zip(zip_path: &Path, dup_name: &str, first: &[u8], second: &[u8]) {
    let mut placeholder = dup_name.as_bytes().to_vec();
    placeholder[0] = if placeholder[0] == b'X' { b'Y' } else { b'X' };
    let placeholder_str = std::str::from_utf8(&placeholder).expect("ascii placeholder");

    build_zip(
        zip_path,
        &[
            (dup_name, first, CompressionMethod::Stored),
            (placeholder_str, second, CompressionMethod::Stored),
        ],
    );

    let mut raw = fs::read(zip_path).expect("read zip for patching");
    let target = dup_name.as_bytes();
    let mut replaced = 0usize;
    let mut i = 0usize;
    while i + placeholder.len() <= raw.len() {
        if &raw[i..i + placeholder.len()] == placeholder.as_slice() {
            raw[i..i + placeholder.len()].copy_from_slice(target);
            replaced += 1;
            i += placeholder.len();
        } else {
            i += 1;
        }
    }
    assert_eq!(
        replaced, 2,
        "expected to patch placeholder in both LFH and CDH"
    );
    fs::write(zip_path, raw).expect("write patched duplicate-entry zip");
}

fn list_dir_names(dir: &Path) -> Vec<String> {
    if !dir.exists() {
        return Vec::new();
    }
    let mut names: Vec<String> = fs::read_dir(dir)
        .expect("read dir")
        .map(|entry| {
            entry
                .expect("dir entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    names
}

const SAMPLE_OFFICIAL_URL: &str =
    "https://github.com/subframe7536/maple-font/releases/download/v7.0/MapleMono-NF-CN.zip";

// ---------------------------------------------------------------------------
// 1. validate_and_resolve_download_url security & SSRF tests
// ---------------------------------------------------------------------------

#[test]
fn url_validator_accepts_valid_https_official_and_mirror_prefixes() {
    let direct = validate_and_resolve_download_url(SAMPLE_OFFICIAL_URL, None)
        .expect("valid official HTTPS URL must succeed");
    assert_eq!(direct, SAMPLE_OFFICIAL_URL);

    let rewritten_no_slash =
        validate_and_resolve_download_url(SAMPLE_OFFICIAL_URL, Some("https://ghfast.top"))
            .expect("valid mirror without trailing slash must succeed");
    assert_eq!(
        rewritten_no_slash,
        format!("https://ghfast.top/{SAMPLE_OFFICIAL_URL}")
    );

    let rewritten_with_slash =
        validate_and_resolve_download_url(SAMPLE_OFFICIAL_URL, Some("https://ghfast.top/"))
            .expect("valid mirror with trailing slash must succeed");
    assert_eq!(
        rewritten_with_slash,
        format!("https://ghfast.top/{SAMPLE_OFFICIAL_URL}")
    );

    // All built-in RECOMMENDED_FONT_SPECS URLs must validate cleanly
    for spec in RECOMMENDED_FONT_SPECS {
        let resolved = validate_and_resolve_download_url(spec.official_url, None)
            .unwrap_or_else(|e| panic!("spec `{}` official_url failed: {e}", spec.id));
        assert_eq!(resolved, spec.official_url);

        let mirrored =
            validate_and_resolve_download_url(spec.official_url, Some("https://ghfast.top"))
                .unwrap_or_else(|e| panic!("spec `{}` mirror failed: {e}", spec.id));
        assert_eq!(mirrored, format!("https://ghfast.top/{}", spec.official_url));
    }
}

#[test]
fn url_validator_rejects_non_https_schemes() {
    let bad_schemes = [
        "http://github.com/subframe7536/maple-font/releases/download/v7.0/MapleMono-NF-CN.zip",
        "http://ghfast.top",
        "file:///etc/passwd",
        "file:///C:/Windows/System32/drivers/etc/hosts",
        "ftp://mirror.example/fonts.zip",
        "data:application/zip;base64,UEsDBAo=",
        "javascript:alert(1)",
        "gopher://127.0.0.1:70/",
        "github.com/a/b.zip",
        "//github.com/a/b.zip",
        "",
    ];

    for bad in bad_schemes {
        assert!(
            validate_and_resolve_download_url(bad, None).is_err(),
            "official_url MUST reject non-HTTPS scheme: `{bad}`"
        );
        if !bad.is_empty() {
            assert!(
                validate_and_resolve_download_url(SAMPLE_OFFICIAL_URL, Some(bad)).is_err(),
                "mirror MUST reject non-HTTPS scheme: `{bad}`"
            );
        }
    }
}

#[test]
fn url_validator_rejects_ssrf_targets_and_obfuscated_ips() {
    let ssrf_targets = [
        // Localhost & loopback
        "https://localhost/",
        "https://LOCALHOST/",
        "https://localhost:8443/",
        "https://localhost./",
        "https://sub.localhost/",
        "https://127.0.0.1/",
        "https://127.0.0.1:8443/",
        "https://127.0.0.2/",
        "https://127.255.255.254/",
        "https://127.1/",
        "https://127.0.1/",
        "https://[::1]/",
        "https://[::1]:8443/",
        "https://[0:0:0:0:0:0:0:1]/",
        // Unspecified
        "https://0.0.0.0/",
        "https://0/",
        "https://[::]/",
        // RFC1918 private ranges
        "https://10.0.0.1/",
        "https://10.255.255.255/",
        "https://172.16.0.1/",
        "https://172.31.255.255/",
        "https://192.168.1.1/",
        "https://192.168.0.1/",
        // Link-local & cloud metadata
        "https://169.254.169.254/",
        "https://169.254.169.254/latest/meta-data/",
        // Decimal / hex / octal obfuscated IPv4
        "http://2130706433/",
        "https://2130706433/",
        "https://0x7f000001/",
        "https://0x7F000001/",
        "https://0x7f.0.0.1/",
        "https://0177.0.0.1/",
        "https://017700000001/",
        "https://167772161/",
        "https://2852039166/",
        "https://3232235777/",
        // IPv4-mapped IPv6 & IPv6 link-local / ULA
        "https://[::ffff:127.0.0.1]/",
        "https://[::ffff:7f00:1]/",
        "https://[::ffff:169.254.169.254]/",
        "https://[::ffff:10.0.0.1]/",
        "https://[::ffff:192.168.1.1]/",
        "https://[fe80::1]/",
        "https://[fc00::1]/",
        "https://[fd00::1]/",
    ];

    for target in ssrf_targets {
        assert!(
            validate_and_resolve_download_url(SAMPLE_OFFICIAL_URL, Some(target)).is_err(),
            "mirror MUST reject SSRF target: `{target}`"
        );
        assert!(
            validate_and_resolve_download_url(target, None).is_err(),
            "official_url MUST reject SSRF target: `{target}`"
        );
    }
}

#[test]
fn url_validator_rejects_userinfo_query_fragment_and_control_chars() {
    let malicious_mirrors = [
        // Userinfo credentials / parser confusion
        "https://user:pass@mirror.example/",
        "https://user@mirror.example/",
        "https://@mirror.example/",
        "https://github.com@127.0.0.1/",
        "https://ghfast.top:pass@mirror.example/",
        // Query and fragment injection
        "https://mirror.example/?x=1",
        "https://mirror.example/prefix?redirect=https://evil.example",
        "https://mirror.example/#frag",
        "https://mirror.example/prefix#frag",
        // Control chars, whitespace, CRLF
        "https://mirror.example/\r\nX-Injected: 1",
        "https://mirror.example/\n",
        "https://mirror.example/\r",
        "https://mirror.example/\0",
        "https://mirror.example/\t",
        "https://mirror.example/path with space",
        "https://mirror .example/",
        "https://mirror.example/\x1f",
    ];

    for bad in malicious_mirrors {
        assert!(
            validate_and_resolve_download_url(SAMPLE_OFFICIAL_URL, Some(bad)).is_err(),
            "mirror MUST reject malicious URL: `{bad:?}`"
        );
        assert!(
            validate_and_resolve_download_url(bad, None).is_err(),
            "official_url MUST reject malicious URL: `{bad:?}`"
        );
    }
}

// ---------------------------------------------------------------------------
// 2. verify_sha256_hex tests
// ---------------------------------------------------------------------------

#[test]
fn verify_sha256_hex_exact_case_insensitive_and_rejects_tampering() {
    let payload = b"Apogee clean-room font sync digest verification payload";
    let digest = Sha256::digest(payload);
    let lower_hex = hex::encode(digest);
    let upper_hex = lower_hex.to_ascii_uppercase();
    let mixed_hex = format!("{}{}", &lower_hex[..32], &upper_hex[32..]);

    // Exact matches (lowercase, uppercase, mixed)
    assert!(verify_sha256_hex(digest.as_slice(), &lower_hex));
    assert!(verify_sha256_hex(digest.as_slice(), &upper_hex));
    assert!(verify_sha256_hex(digest.as_slice(), &mixed_hex));

    // 1-bit flip at start, middle, and end of digest MUST fail
    for (byte_idx, bit_mask) in [(0, 0x01u8), (0, 0x80), (15, 0x10), (31, 0x01), (31, 0x80)] {
        let mut flipped = digest.to_vec();
        flipped[byte_idx] ^= bit_mask;
        assert!(
            !verify_sha256_hex(&flipped, &lower_hex),
            "1-bit flip at byte {byte_idx} mask {bit_mask:#x} must be rejected"
        );
    }

    // Truncated, overlong, non-hex, whitespace-padded, wrong digest length MUST fail
    assert!(!verify_sha256_hex(digest.as_slice(), &lower_hex[..63]));
    assert!(!verify_sha256_hex(digest.as_slice(), &lower_hex[..62]));
    assert!(!verify_sha256_hex(digest.as_slice(), ""));
    assert!(!verify_sha256_hex(&[], ""));
    assert!(!verify_sha256_hex(
        digest.as_slice(),
        &format!("{lower_hex}0")
    ));
    assert!(!verify_sha256_hex(
        digest.as_slice(),
        &format!("{lower_hex}00")
    ));
    assert!(!verify_sha256_hex(
        digest.as_slice(),
        &format!(" {lower_hex}")
    ));
    assert!(!verify_sha256_hex(
        digest.as_slice(),
        &format!("{lower_hex}\n")
    ));
    assert!(!verify_sha256_hex(
        digest.as_slice(),
        &format!("g{}", &lower_hex[1..])
    ));
    assert!(!verify_sha256_hex(
        digest.as_slice(),
        &"z".repeat(64)
    ));
    assert!(!verify_sha256_hex(&digest[..31], &lower_hex));

    let mut extended = digest.to_vec();
    extended.push(0x00);
    assert!(!verify_sha256_hex(&extended, &lower_hex));
}

// ---------------------------------------------------------------------------
// 3. extract_allowlisted_zip_entries security & atomicity tests
// ---------------------------------------------------------------------------

#[test]
fn zip_extractor_rejects_zip_slip_and_nested_paths_with_zero_residue() {
    let allowlist = ["MapleMono-NF-CN-Regular.ttf"];

    let traversal_cases: &[(&str, &[(&str, &[u8], CompressionMethod)])] = &[
        (
            "dotdot-evil-alone",
            &[("../evil.ttf", b"evil", CompressionMethod::Stored)],
        ),
        (
            "dotdot-evil-alongside-valid",
            &[
                (
                    "MapleMono-NF-CN-Regular.ttf",
                    b"good",
                    CompressionMethod::Stored,
                ),
                ("../evil.ttf", b"evil", CompressionMethod::Stored),
            ],
        ),
        (
            "double-dotdot-target",
            &[(
                "../../MapleMono-NF-CN-Regular.ttf",
                b"evil",
                CompressionMethod::Stored,
            )],
        ),
        (
            "absolute-unix-path",
            &[
                (
                    "MapleMono-NF-CN-Regular.ttf",
                    b"good",
                    CompressionMethod::Stored,
                ),
                ("/etc/passwd", b"root:x:0:0", CompressionMethod::Stored),
            ],
        ),
        (
            "nested-subdir-target",
            &[(
                "sub/MapleMono-NF-CN-Regular.ttf",
                b"nested",
                CompressionMethod::Stored,
            )],
        ),
        (
            "windows-drive-path",
            &[
                (
                    "MapleMono-NF-CN-Regular.ttf",
                    b"good",
                    CompressionMethod::Stored,
                ),
                ("C:\\evil.ttf", b"evil", CompressionMethod::Stored),
            ],
        ),
        (
            "backslash-dotdot-traversal",
            &[
                (
                    "MapleMono-NF-CN-Regular.ttf",
                    b"good",
                    CompressionMethod::Stored,
                ),
                ("..\\evil.ttf", b"evil", CompressionMethod::Stored),
            ],
        ),
        (
            "backslash-subdir-target",
            &[(
                "sub\\MapleMono-NF-CN-Regular.ttf",
                b"nested",
                CompressionMethod::Stored,
            )],
        ),
    ];

    for (label, entries) in traversal_cases {
        let root = TempDir::new(&format!("zipslip-{label}"));
        let zip_path = root.path().join("archive.zip");
        let dest_dir = root.path().join("nested").join("dest");
        fs::create_dir_all(&dest_dir).expect("create dest_dir");

        build_zip(&zip_path, entries);

        let result = extract_allowlisted_zip_entries(
            &zip_path,
            &dest_dir,
            &allowlist,
            1024 * 1024,
            2 * 1024 * 1024,
        );
        assert!(
            result.is_err(),
            "case `{label}` MUST fail zip extraction, got: {result:?}"
        );
        assert!(
            list_dir_names(&dest_dir).is_empty(),
            "case `{label}` left unexpected files in dest_dir: {:?}",
            list_dir_names(&dest_dir)
        );
        assert!(
            !root.path().join("nested").join("evil.ttf").exists(),
            "case `{label}` escaped into parent dir!"
        );
        assert!(
            !root.path().join("MapleMono-NF-CN-Regular.ttf").exists(),
            "case `{label}` escaped two levels up!"
        );
    }
}

#[test]
fn zip_extractor_rejects_zip_bomb_entry_and_total_caps_with_zero_residue() {
    // Case A: Highly compressible Deflated single entry exceeding max_entry_bytes
    {
        let root = TempDir::new("zipbomb-entry");
        let zip_path = root.path().join("bomb.zip");
        let dest_dir = root.path().join("dest");
        fs::create_dir_all(&dest_dir).expect("create dest_dir");

        let bomb_payload = vec![0u8; 64 * 1024]; // 64 KiB of zeros compresses to ~100 bytes
        build_zip(
            &zip_path,
            &[(
                "MapleMono-NF-CN-Regular.ttf",
                &bomb_payload,
                CompressionMethod::Deflated,
            )],
        );

        let res = extract_allowlisted_zip_entries(
            &zip_path,
            &dest_dir,
            &["MapleMono-NF-CN-Regular.ttf"],
            4096, // 4 KiB per-entry cap
            1024 * 1024,
        );
        assert!(
            res.is_err(),
            "deflated entry exceeding max_entry_bytes must be rejected"
        );
        assert!(
            list_dir_names(&dest_dir).is_empty(),
            "failed entry-cap extraction must leave ZERO files or .tmp files in dest_dir: {:?}",
            list_dir_names(&dest_dir)
        );
    }

    // Case B: Cumulative total exceeds max_total_bytes even though each entry fits max_entry_bytes
    {
        let root = TempDir::new("zipbomb-total");
        let zip_path = root.path().join("total-bomb.zip");
        let dest_dir = root.path().join("dest");
        fs::create_dir_all(&dest_dir).expect("create dest_dir");

        let chunk_a = vec![b'A'; 700];
        let chunk_b = vec![b'B'; 700];
        build_zip(
            &zip_path,
            &[
                (
                    "MapleMono-NF-CN-Regular.ttf",
                    &chunk_a,
                    CompressionMethod::Deflated,
                ),
                (
                    "MapleMono-NF-CN-Bold.ttf",
                    &chunk_b,
                    CompressionMethod::Deflated,
                ),
            ],
        );

        let res = extract_allowlisted_zip_entries(
            &zip_path,
            &dest_dir,
            &["MapleMono-NF-CN-Regular.ttf", "MapleMono-NF-CN-Bold.ttf"],
            800,  // each entry (700) <= 800
            1000, // cumulative (1400) > 1000
        );
        assert!(
            res.is_err(),
            "cumulative bytes exceeding max_total_bytes must be rejected"
        );
        assert!(
            list_dir_names(&dest_dir).is_empty(),
            "failed total-cap extraction must roll back and leave ZERO files or .tmp files: {:?}",
            list_dir_names(&dest_dir)
        );
    }
}

#[test]
fn zip_extractor_rejects_duplicate_and_missing_allowlisted_entries() {
    // Case A: Duplicate allowlisted entry (crafted raw ZIP with two identical filenames)
    {
        let root = TempDir::new("zip-dup");
        let zip_path = root.path().join("dup.zip");
        let dest_dir = root.path().join("dest");
        fs::create_dir_all(&dest_dir).expect("create dest_dir");

        build_duplicate_entry_zip(
            &zip_path,
            "MapleMono-NF-CN-Regular.ttf",
            b"first-version",
            b"second-version",
        );

        // Sanity-check raw ZIP bytes: genuinely 2 LFHs + 2 CDHs all carrying the identical filename
        {
            let raw = fs::read(&zip_path).expect("read crafted dup zip");
            let name = b"MapleMono-NF-CN-Regular.ttf";
            assert_eq!(
                raw.windows(4).filter(|w| *w == b"PK\x03\x04").count(),
                2,
                "crafted zip must contain 2 Local File Headers"
            );
            assert_eq!(
                raw.windows(4).filter(|w| *w == b"PK\x01\x02").count(),
                2,
                "crafted zip must contain 2 Central Directory File Headers"
            );
            assert_eq!(
                raw.windows(name.len()).filter(|w| *w == name.as_slice()).count(),
                4,
                "crafted zip must carry the duplicate filename in both LFHs and both CDHs"
            );
        }

        let res = extract_allowlisted_zip_entries(
            &zip_path,
            &dest_dir,
            &["MapleMono-NF-CN-Regular.ttf"],
            4096,
            8192,
        );
        assert!(
            res.is_err(),
            "duplicate allowlisted entry must be rejected, got: {res:?}"
        );
        assert!(
            list_dir_names(&dest_dir).is_empty(),
            "duplicate failure must leave ZERO files in dest_dir: {:?}",
            list_dir_names(&dest_dir)
        );
    }

    // Case B: Missing required allowlisted entry (partial match)
    {
        let root = TempDir::new("zip-missing");
        let zip_path = root.path().join("partial.zip");
        let dest_dir = root.path().join("dest");
        fs::create_dir_all(&dest_dir).expect("create dest_dir");

        build_zip(
            &zip_path,
            &[(
                "MapleMono-NF-CN-Regular.ttf",
                b"only-regular",
                CompressionMethod::Stored,
            )],
        );

        let res = extract_allowlisted_zip_entries(
            &zip_path,
            &dest_dir,
            &["MapleMono-NF-CN-Regular.ttf", "MapleMono-NF-CN-Bold.ttf"],
            4096,
            8192,
        );
        assert!(
            res.is_err(),
            "missing required allowlisted entry must be rejected"
        );
        assert!(
            list_dir_names(&dest_dir).is_empty(),
            "missing-entry failure must leave ZERO files in dest_dir: {:?}",
            list_dir_names(&dest_dir)
        );
    }

    // Case C: Corrupt non-zip file
    {
        let root = TempDir::new("zip-corrupt");
        let zip_path = root.path().join("corrupt.zip");
        let dest_dir = root.path().join("dest");
        fs::create_dir_all(&dest_dir).expect("create dest_dir");
        fs::write(&zip_path, b"not a zip file at all").expect("write corrupt file");

        let res = extract_allowlisted_zip_entries(
            &zip_path,
            &dest_dir,
            &["MapleMono-NF-CN-Regular.ttf"],
            4096,
            8192,
        );
        assert!(res.is_err());
        assert!(list_dir_names(&dest_dir).is_empty());
    }
}

#[test]
fn zip_extractor_extracts_valid_allowlisted_entries_ignores_junk_and_leaves_no_tmp() {
    let root = TempDir::new("zip-valid");
    let zip_path = root.path().join("valid.zip");
    let dest_dir = root.path().join("dest");
    fs::create_dir_all(&dest_dir).expect("create dest_dir");

    let regular_bytes: Vec<u8> = (0u8..=255).cycle().take(2048).collect();
    let bold_bytes: Vec<u8> = (0u8..=255).rev().cycle().take(1536).collect();

    build_zip(
        &zip_path,
        &[
            ("README.md", b"# Junk doc", CompressionMethod::Deflated),
            ("OFL.txt", b"License text", CompressionMethod::Stored),
            ("unwanted.ttf", b"ignore-me", CompressionMethod::Stored),
            (
                "MapleMono-NF-CN-Regular.ttf",
                &regular_bytes,
                CompressionMethod::Deflated,
            ),
            (
                "MapleMono-NF-CN-Bold.ttf",
                &bold_bytes,
                CompressionMethod::Stored,
            ),
        ],
    );

    let mut extracted = extract_allowlisted_zip_entries(
        &zip_path,
        &dest_dir,
        &["MapleMono-NF-CN-Regular.ttf", "MapleMono-NF-CN-Bold.ttf"],
        2048,        // exact boundary fit for regular_bytes
        2048 + 1536, // exact boundary fit for cumulative total
    )
    .expect("valid allowlisted zip must extract cleanly");
    extracted.sort();
    assert_eq!(
        extracted,
        vec![
            "MapleMono-NF-CN-Bold.ttf".to_string(),
            "MapleMono-NF-CN-Regular.ttf".to_string(),
        ]
    );

    // Exact directory contents: ONLY the 2 allowlisted files, zero junk, zero .tmp files
    let on_disk = list_dir_names(&dest_dir);
    assert_eq!(
        on_disk,
        vec![
            "MapleMono-NF-CN-Bold.ttf".to_string(),
            "MapleMono-NF-CN-Regular.ttf".to_string(),
        ],
        "dest_dir must contain only allowlisted files and zero leftover .tmp files"
    );

    // Exact byte fidelity
    assert_eq!(
        fs::read(dest_dir.join("MapleMono-NF-CN-Regular.ttf")).expect("read regular"),
        regular_bytes
    );
    assert_eq!(
        fs::read(dest_dir.join("MapleMono-NF-CN-Bold.ttf")).expect("read bold"),
        bold_bytes
    );

    // Re-extracting updated payloads into existing dest_dir atomically replaces files with zero .tmp residue
    let updated_regular = b"updated-regular-font-bytes".to_vec();
    let updated_bold = b"updated-bold-font-bytes".to_vec();
    let zip_path_v2 = root.path().join("valid-v2.zip");
    build_zip(
        &zip_path_v2,
        &[
            (
                "MapleMono-NF-CN-Regular.ttf",
                &updated_regular,
                CompressionMethod::Stored,
            ),
            (
                "MapleMono-NF-CN-Bold.ttf",
                &updated_bold,
                CompressionMethod::Deflated,
            ),
        ],
    );
    extract_allowlisted_zip_entries(
        &zip_path_v2,
        &dest_dir,
        &["MapleMono-NF-CN-Regular.ttf", "MapleMono-NF-CN-Bold.ttf"],
        4096,
        8192,
    )
    .expect("atomic overwrite extraction must succeed");
    assert_eq!(
        list_dir_names(&dest_dir),
        vec![
            "MapleMono-NF-CN-Bold.ttf".to_string(),
            "MapleMono-NF-CN-Regular.ttf".to_string(),
        ],
        "atomic re-extraction must leave zero .tmp files"
    );
    assert_eq!(
        fs::read(dest_dir.join("MapleMono-NF-CN-Regular.ttf")).expect("read updated regular"),
        updated_regular
    );
    assert_eq!(
        fs::read(dest_dir.join("MapleMono-NF-CN-Bold.ttf")).expect("read updated bold"),
        updated_bold
    );
}

#[test]
fn font_source_and_status_converters_map_all_variants_losslessly() {
    assert_eq!(
        convert_font_source(InstalledFontSource::System),
        FontInstallSource::System
    );
    assert_eq!(
        convert_font_source(InstalledFontSource::LocalDir),
        FontInstallSource::LocalDir
    );
    assert_eq!(
        convert_font_source(InstalledFontSource::NotNeeded),
        FontInstallSource::NotNeeded
    );
    assert_eq!(
        convert_font_source(InstalledFontSource::Missing),
        FontInstallSource::Missing
    );

    let converted = convert_font_status(InstalledFontStatus {
        id: "maple-mono-nf-cn".into(),
        family: "Maple Mono NF CN".into(),
        source: InstalledFontSource::LocalDir,
        download_mb: 18,
    });
    assert_eq!(converted.id, "maple-mono-nf-cn");
    assert_eq!(converted.family, "Maple Mono NF CN");
    assert_eq!(converted.source, FontInstallSource::LocalDir);
    assert_eq!(converted.download_mb, 18);
}
