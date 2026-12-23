use apogee_platform::{platform_id, write_file_atomic};
use apogee_protocol::{ApogeeConfig, DaemonCapabilities, RecommendedFontStatus};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, RwLock};
use tracing::warn;

fn fallback_capabilities() -> DaemonCapabilities {
    DaemonCapabilities {
        platform: platform_id().to_string(),
        wallpaper_worker_available: false,
        we_workshop_supported: cfg!(target_os = "windows"),
        we_live_capture_supported: cfg!(target_os = "windows"),
        pure_rust_diff: true,
        subpanel_attach_supported: true,
        system_terminal_font: None,
        recommended_fonts: None,
    }
}

fn write_config_sync(path: &Path, cfg: &ApogeeConfig) -> bool {
    match serde_json::to_vec_pretty(cfg) {
        Ok(bytes) => match write_file_atomic(path, &bytes) {
            Ok(()) => true,
            Err(e) => {
                warn!("failed persisting config: {e}");
                false
            }
        },
        Err(e) => {
            warn!("failed serializing config: {e}");
            false
        }
    }
}

/// Serializes off-thread config disk writes by monotonic revision so concurrent `PatchConfig`
/// updates never hold the in-memory config write lock during disk I/O and can never overwrite
/// a newer persisted (or observed) config snapshot with an older one.
#[derive(Default)]
pub struct OrderedConfigPersister {
    highest_seen_rev: AtomicU64,
    last_persisted_rev: Mutex<u64>,
}

impl OrderedConfigPersister {
    pub fn new() -> Self {
        Self {
            highest_seen_rev: AtomicU64::new(0),
            last_persisted_rev: Mutex::new(0),
        }
    }

    /// Persists `cfg` at monotonic revision `rev` via `tokio::task::spawn_blocking`.
    /// Returns `true` if the snapshot was written to disk, or `false` if skipped because a
    /// strictly newer revision has already been observed, an equal/newer revision was already
    /// persisted, or the disk write failed.
    pub async fn persist_ordered(&self, path: PathBuf, cfg: ApogeeConfig, rev: u64) -> bool {
        self.highest_seen_rev.fetch_max(rev, Ordering::AcqRel);
        let mut last_rev = self.last_persisted_rev.lock().await;
        let highest = self.highest_seen_rev.load(Ordering::Acquire);
        if rev < highest || rev <= *last_rev {
            return false;
        }
        match tokio::task::spawn_blocking(move || write_config_sync(&path, &cfg)).await {
            Ok(true) => {
                *last_rev = rev;
                true
            }
            Ok(false) => false,
            Err(e) => {
                warn!("config persistence blocking task panicked: {e}");
                false
            }
        }
    }

    pub async fn last_persisted_rev(&self) -> u64 {
        *self.last_persisted_rev.lock().await
    }

    pub fn highest_seen_rev(&self) -> u64 {
        self.highest_seen_rev.load(Ordering::Acquire)
    }
}

#[derive(Default)]
struct CapabilitiesCacheState {
    cached: Option<DaemonCapabilities>,
    invalidate_gen: u64,
    fonts_gen: u64,
    latest_fonts: Option<Vec<RecommendedFontStatus>>,
}

/// Async-safe cache for `DaemonCapabilities`, offloading synchronous OS font/terminal probes
/// onto Tokio's blocking pool so repeated `sub-panel` WS connections never block async workers.
#[derive(Default)]
pub struct CapabilitiesCache {
    state: RwLock<CapabilitiesCacheState>,
    refresh_lock: Mutex<()>,
}

impl CapabilitiesCache {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(CapabilitiesCacheState::default()),
            refresh_lock: Mutex::new(()),
        }
    }

    pub async fn get_cached(&self) -> Option<DaemonCapabilities> {
        self.state.read().await.cached.clone()
    }

    /// Returns cached capabilities in O(1), or probes once off-thread under a coalescing lock.
    pub async fn get_or_build<F>(&self, builder: F) -> DaemonCapabilities
    where
        F: FnOnce() -> DaemonCapabilities + Send + 'static,
    {
        if let Some(caps) = self.state.read().await.cached.clone() {
            return caps;
        }
        let _guard = self.refresh_lock.lock().await;
        let (start_inv_gen, start_fonts_gen) = {
            let st = self.state.read().await;
            if let Some(caps) = st.cached.clone() {
                return caps;
            }
            (st.invalidate_gen, st.fonts_gen)
        };
        match tokio::task::spawn_blocking(builder).await {
            Ok(mut built) => {
                let mut st = self.state.write().await;
                if st.invalidate_gen == start_inv_gen {
                    if st.fonts_gen != start_fonts_gen
                        && let Some(ref newer_fonts) = st.latest_fonts
                    {
                        built.recommended_fonts = Some(newer_fonts.clone());
                    }
                    st.cached = Some(built.clone());
                }
                built
            }
            Err(e) => {
                warn!("capabilities probe blocking task panicked: {e}");
                fallback_capabilities()
            }
        }
    }

    /// Forces an off-thread capabilities rebuild and replaces the cached snapshot.
    pub async fn refresh<F>(&self, builder: F) -> DaemonCapabilities
    where
        F: FnOnce() -> DaemonCapabilities + Send + 'static,
    {
        let _guard = self.refresh_lock.lock().await;
        let (start_inv_gen, start_fonts_gen) = {
            let st = self.state.read().await;
            (st.invalidate_gen, st.fonts_gen)
        };
        match tokio::task::spawn_blocking(builder).await {
            Ok(mut built) => {
                let mut st = self.state.write().await;
                if st.invalidate_gen == start_inv_gen {
                    if st.fonts_gen != start_fonts_gen
                        && let Some(ref newer_fonts) = st.latest_fonts
                    {
                        built.recommended_fonts = Some(newer_fonts.clone());
                    }
                    st.cached = Some(built.clone());
                }
                built
            }
            Err(e) => {
                warn!("capabilities refresh blocking task panicked: {e}");
                self.state
                    .read()
                    .await
                    .cached
                    .clone()
                    .unwrap_or_else(fallback_capabilities)
            }
        }
    }

    /// Updates the cached `recommended_fonts` snapshot immediately when font sync finishes.
    /// Also records `fonts_gen` / `latest_fonts` so any in-flight `get_or_build()` or `refresh()`
    /// probe started earlier cannot clobber the fresher font statuses upon completion.
    pub async fn update_recommended_fonts(&self, fonts: Vec<RecommendedFontStatus>) {
        let mut st = self.state.write().await;
        st.fonts_gen = st.fonts_gen.wrapping_add(1);
        st.latest_fonts = Some(fonts.clone());
        if let Some(caps) = st.cached.as_mut() {
            caps.recommended_fonts = Some(fonts);
        }
    }

    pub async fn invalidate(&self) {
        let mut st = self.state.write().await;
        st.invalidate_gen = st.invalidate_gen.wrapping_add(1);
        st.cached = None;
        st.latest_fonts = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;

    #[tokio::test]
    async fn ordered_config_persister_blocks_stale_rev_after_newer_transient_failure() {
        let tmp = std::env::temp_dir().join(format!(
            "apogee-runtime-persister-transient-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg_path = tmp.join("config.json");
        std::fs::create_dir_all(&cfg_path).unwrap();

        let persister = OrderedConfigPersister::new();
        let mut cfg2 = ApogeeConfig::default();
        cfg2.typography.mono_family = "Rev2Font".into();
        assert!(!persister.persist_ordered(cfg_path.clone(), cfg2, 2).await);
        assert_eq!(persister.highest_seen_rev(), 2);

        std::fs::remove_dir(&cfg_path).unwrap();
        let mut cfg1 = ApogeeConfig::default();
        cfg1.typography.mono_family = "StaleRev1Font".into();
        assert!(!persister.persist_ordered(cfg_path.clone(), cfg1, 1).await);
        assert!(!cfg_path.exists());

        let mut cfg3 = ApogeeConfig::default();
        cfg3.typography.mono_family = "Rev3Font".into();
        assert!(persister.persist_ordered(cfg_path.clone(), cfg3, 3).await);
        assert_eq!(persister.last_persisted_rev().await, 3);
        let persisted: ApogeeConfig =
            serde_json::from_slice(&std::fs::read(&cfg_path).unwrap()).unwrap();
        assert_eq!(persisted.typography.mono_family, "Rev3Font");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn ordered_config_persister_concurrent_writes_leave_highest_rev_on_disk() {
        let tmp = std::env::temp_dir().join(format!(
            "apogee-runtime-persister-concurrent-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let cfg_path = tmp.join("config.json");

        let persister = Arc::new(OrderedConfigPersister::new());
        let mut handles = Vec::new();
        for rev in [3u64, 1, 5, 2, 4] {
            let p = Arc::clone(&persister);
            let path = cfg_path.clone();
            handles.push(tokio::spawn(async move {
                let mut cfg = ApogeeConfig::default();
                cfg.typography.mono_family = format!("FontRev{rev}");
                p.persist_ordered(path, cfg, rev).await
            }));
        }
        for h in handles {
            let _ = h.await.unwrap();
        }
        assert_eq!(persister.last_persisted_rev().await, 5);
        let persisted: ApogeeConfig =
            serde_json::from_slice(&std::fs::read(&cfg_path).unwrap()).unwrap();
        assert_eq!(persisted.typography.mono_family, "FontRev5");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn capabilities_cache_coalesces_concurrent_probes_and_survives_panic() {
        let cache = Arc::new(CapabilitiesCache::new());
        let fallback = cache
            .get_or_build(|| -> DaemonCapabilities {
                panic!("simulated probe panic");
            })
            .await;
        assert!(fallback.pure_rust_diff);
        assert!(cache.get_cached().await.is_none());

        let calls = Arc::new(AtomicUsize::new(0));
        let mut handles = Vec::new();
        for _ in 0..8 {
            let c = Arc::clone(&cache);
            let counter = Arc::clone(&calls);
            handles.push(tokio::spawn(async move {
                c.get_or_build(move || {
                    counter.fetch_add(1, Ordering::SeqCst);
                    std::thread::sleep(std::time::Duration::from_millis(15));
                    DaemonCapabilities {
                        platform: "windows".into(),
                        wallpaper_worker_available: true,
                        we_workshop_supported: true,
                        we_live_capture_supported: true,
                        pure_rust_diff: true,
                        subpanel_attach_supported: true,
                        system_terminal_font: Some("Maple Mono".into()),
                        recommended_fonts: None,
                    }
                })
                .await
            }));
        }
        for h in handles {
            let caps = h.await.unwrap();
            assert_eq!(caps.system_terminal_font.as_deref(), Some("Maple Mono"));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Refresh panic preserves existing cached snapshot
        let preserved = cache
            .refresh(|| -> DaemonCapabilities {
                panic!("simulated refresh panic");
            })
            .await;
        assert_eq!(preserved.system_terminal_font.as_deref(), Some("Maple Mono"));
    }
}
